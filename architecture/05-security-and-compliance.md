# 5. Security and compliance

## Threat model in brief

| Asset | Threat | Primary controls |
| --- | --- | --- |
| Customer and contact data | Bulk export by a compromised or departing user | Record-level access, export limits and approval, export audit, anomaly alert |
| User sessions | Token theft | Short-lived tokens, refresh rotation, SSO with MFA, conditional access at the IdP |
| Application | Injection, broken access control | Parameterised queries, authorisation enforced in one layer, WAF, dependency scanning |
| Container supply chain | Malicious or vulnerable image reaches production | Signed images, admission verification, digest pinning, SBOM |
| Cluster | Lateral movement after a pod compromise | Default-deny network policy, restricted pod security, no service account tokens by default |
| Secrets | Credential leak through Git or logs | Secret manager, workload identity, log redaction |
| Change process | Unreviewed change to production | Git as the only path, protected branches, signed commits |

## Identity and access

### People

- Sign-in is OIDC against the corporate identity provider. The CRM stores no
  passwords.
- Access tokens last 15 minutes. Refresh tokens rotate on every use.
- **Role-based access** decides what a user can do: sales rep, sales manager,
  service agent, administrator, auditor. Roles come from IdP groups.
- **Record-level access** decides which records they can do it to: a rep sees the
  accounts in their territories, a manager sees their team's. This is enforced with
  PostgreSQL row-level security, with the user's territory set as a session
  variable at the start of each transaction. A bug in a query cannot leak another
  territory's data, because the database itself refuses.

### Engineers

- No standing access to production. Read access to logs, metrics and traces is
  through the observability tools.
- Break-glass access to the cluster is requested, approved by a second person,
  time-limited to one hour and recorded.
- Kubernetes authentication is through the IdP. There are no shared kubeconfigs or
  long-lived cluster credentials.

### Workloads

- Each workload has its own `ServiceAccount` mapped to a cloud identity with the
  minimum permissions it needs. No static cloud credentials exist anywhere.
- `automountServiceAccountToken: false` unless the workload calls the Kubernetes
  API. None of the CRM workloads do.

## Network

```mermaid
flowchart LR
  internet((Internet)) --> waf[CDN and WAF]
  waf --> gw[gateway-system]
  gw --> web[crm-web :8080]
  gw --> api[crm-api :8080]
  api --> pg[(PostgreSQL :5432)]
  api --> cache[(Valkey :6379)]
  api --> nats[crm-messaging :4222]
  worker[crm-worker] --> nats
  worker --> pg
  worker --> egress[Egress gateway<br/>allow-listed hosts]
```

- Nodes have private addresses only. The Kubernetes API endpoint is private.
- **Default deny in every namespace**, both directions. The diagram above is the
  complete list of allowed flows, and each arrow is one `NetworkPolicy` rule in
  [`deploy/base/networkpolicy.yaml`](../deploy/base/networkpolicy.yaml).
- Only `crm-worker` may reach the internet, and only through an egress gateway that
  allow-lists the mail platform and ERP hosts.
- Managed data stores are reachable only over private endpoints, from the node
  subnets.

## Workload hardening

Every pod in the `crm` namespace:

- Runs as a non-root user with a read-only root filesystem
- Drops all Linux capabilities and disallows privilege escalation
- Uses the `RuntimeDefault` seccomp profile
- Runs a distroless image, referenced by digest

These are enforced twice: by the `restricted` Pod Security level on the namespace,
and by the manifests themselves, so a pod that would be rejected never reaches the
cluster.

## Supply chain

```mermaid
flowchart LR
  commit[Signed commit] --> ci[CI: build, test, scan]
  ci --> sbom[SBOM and provenance]
  ci --> sign[Sign image]
  sign --> reg[(Registry)]
  reg --> pr[Pull request bumps the digest in deploy/]
  pr --> argo[Argo CD sync]
  argo --> adm{Admission:<br/>signature valid?}
  adm -- yes --> run[Pod runs]
  adm -- no --> reject[Rejected and alerted]
```

- Builds run on ephemeral runners with no production credentials.
- Images are signed with keyless signing tied to the CI identity. Kyverno verifies
  the signature at admission and rejects anything else.
- Dependencies and base images are scanned in CI and again nightly against what is
  running. A critical finding with a fix available blocks the build and has a
  seven-day remediation target for running workloads.
- Automated pull requests keep dependencies and base images current.

## Secrets

- Secrets live in the cloud secret manager. External Secrets Operator syncs them
  into the namespace. Git contains only references.
- Database credentials are rotated every 30 days by the secret manager. The API
  reloads them without a restart.
- Kubernetes Secrets are encrypted at rest with a key from the key management
  service.

## Audit and detection

| Source | Captures | Retention |
| --- | --- | --- |
| Application audit log | Who read, changed, exported or deleted which record | Per compliance policy, in PostgreSQL then archived |
| Kubernetes audit log | Every API server request | 1 year |
| Cloud audit log | Infrastructure and IAM changes | 1 year |
| Git history | Every change to production configuration | Permanent |

All four feed the security monitoring platform. Alerts that matter most for a CRM:
unusual export volume, access outside a user's normal territories, break-glass use
and admission rejections.

## Compliance mapping

| Requirement | Control | Evidence |
| --- | --- | --- |
| SOC 2 CC6: logical access | SSO, RBAC, record-level security, no standing production access | IdP group export, access review, break-glass log |
| SOC 2 CC7: system operations | Monitoring, alerting, incident process | Alert history, incident reviews |
| SOC 2 CC8: change management | All change through reviewed pull requests | Git history, Argo CD sync history |
| GDPR Art. 5: minimisation and retention | Partition-based retention, personal data inventory | Retention job logs, generated inventory |
| GDPR Art. 15 and 17: access and erasure | Export and erasure workflows | Workflow completion records |
| GDPR Art. 32: security of processing | Encryption, access control, resilience testing | Configuration in Git, DR exercise reports |
| GDPR Art. 33: breach notification | Detection and an incident runbook with the 72-hour clock | Runbook, exercise record |
