# 3. Kubernetes platform

## Cluster topology

| Cluster | Purpose | Shape |
| --- | --- | --- |
| `prod-eu-1` | Production | One region, three zones, private nodes |
| `nonprod-eu-1` | Development and staging, separated by namespace | One region, three zones, smaller nodes |
| `prod-eu-2` | Disaster recovery | Infrastructure code ready, cluster created on demand; see [document 6](06-reliability-and-operations.md) |

Production and non-production are separate clusters in separate cloud accounts. A
mistake in staging cannot reach production data, and cluster upgrades are rehearsed
on non-production first.

### Mapping to the major clouds

The design is provider-neutral. This is how each building block lands.

| Building block | AWS | Azure | Google Cloud |
| --- | --- | --- | --- |
| Kubernetes | EKS | AKS | GKE |
| PostgreSQL | RDS for PostgreSQL, Multi-AZ | Azure Database for PostgreSQL, zone-redundant | Cloud SQL for PostgreSQL, regional |
| Cache | ElastiCache for Valkey | Azure Managed Redis | Memorystore for Valkey |
| Object storage | S3 | Blob Storage | Cloud Storage |
| Secrets | Secrets Manager | Key Vault | Secret Manager |
| Workload identity | EKS Pod Identity | Entra Workload ID | Workload Identity Federation |
| Edge | CloudFront and WAF | Front Door | Cloud CDN and Cloud Armor |

## Node pools

| Pool | Runs | Sizing | Notes |
| --- | --- | --- | --- |
| `system` | Gateway, Argo CD, policy, observability agents, DNS | 3 nodes, one per zone | Tainted so application pods stay off it |
| `app` | `crm-web`, `crm-api`, NATS | 6 nodes at rest (two per zone), autoscaled to 12 | On-demand capacity |
| `worker` | `crm-worker` | 0 to 6 nodes, autoscaled | Spot or preemptible capacity; jobs are idempotent and retried |

Node autoscaling adds capacity when pods are unschedulable and removes nodes that
stay underused. Workers tolerate interruption by design: a job is acknowledged only
after it completes, so a reclaimed node costs a retry, never data.

## Namespaces

| Namespace | Contents | Owner |
| --- | --- | --- |
| `crm` | `crm-web`, `crm-api`, `crm-worker` | Product team |
| `crm-messaging` | NATS JetStream | Platform team |
| `gateway-system` | Envoy Gateway and the shared `Gateway` | Platform team |
| `argocd`, `external-secrets`, `kyverno`, `keda`, `observability` | Platform services | Platform team |

Every application namespace gets a `ResourceQuota`, a `LimitRange`, a default-deny
`NetworkPolicy` and the `restricted` Pod Security level, applied by the platform
team when the namespace is created.

## Workload design

The manifests are in [`deploy/`](../deploy/). The choices behind them:

### Availability

- **Spread across zones.** `topologySpreadConstraints` with `maxSkew: 1` on the zone
  key. Losing a zone removes at most a third of any workload.
- **Spread across nodes** with a second, softer constraint on hostname.
- **PodDisruptionBudgets** keep at least two thirds of the API available during
  node drains, so cluster upgrades never take the service down.
- **Rolling updates with `maxUnavailable: 0`.** Capacity never drops during a
  release. A new pod must pass readiness before an old one is removed.

### Health and lifecycle

| Probe | Endpoint | Meaning |
| --- | --- | --- |
| Startup | `/healthz` | The process has started. Protects slow starts from the liveness probe. |
| Liveness | `/healthz` | The process is not deadlocked. It does not check dependencies, so a database blip never causes a restart storm. |
| Readiness | `/readyz` | The pod can serve: database reachable, migrations at the expected version. Failing it removes the pod from the gateway without restarting it. |

On `SIGTERM` the API fails readiness, waits for the gateway to stop sending traffic,
finishes in-flight requests and exits. The wait is 10 seconds, which covers endpoint
propagation, and `terminationGracePeriodSeconds` is 45. The delay is in the process
because the distroless image has no shell for a `preStop` command to run.

### Resources

| Workload | CPU request | Memory request | Memory limit | CPU limit |
| --- | --- | --- | --- | --- |
| `crm-api` | 500m | 512Mi | 512Mi | none |
| `crm-worker` | 250m | 512Mi | 768Mi | none |
| `crm-web` | 50m | 64Mi | 64Mi | none |

Memory request equals the limit for the API so the pod is never a surprise eviction
candidate. CPU limits are omitted on purpose: CPU is compressible, requests already
guarantee a fair share, and limits cause throttling that shows up as tail latency.

### Autoscaling

- **`crm-api`: HorizontalPodAutoscaler**, 6 to 24 replicas, target 60% of CPU
  request. Scale-up may double the replica count every 30 seconds. Scale-down
  waits for five minutes of lower demand and removes at most 25% a minute.
- **`crm-worker`: KEDA `ScaledObject`**, 2 to 12 replicas, one replica per 20
  pending messages on the JetStream consumer.
- **Why six API replicas at rest.** Peak is 200 requests per second and one pod
  serves 25, so eight pods carry the peak. Six covers normal daytime load with a
  zone lost, and the autoscaler covers the rest. This is an assumption to confirm
  under load test (see [document 1](01-business-context.md#assumptions-to-validate)).

### Scheduling priority

| PriorityClass | Used by | Effect |
| --- | --- | --- |
| `crm-interactive` | `crm-api`, `crm-web`, gateway | Scheduled first; may preempt batch work |
| `crm-batch` | `crm-worker` | Yields capacity to interactive pods when a zone is lost |

When a zone fails, interactive pods preempt workers on the surviving nodes at once,
and the workers come back when the node autoscaler adds capacity. Users keep
working; lead scores arrive a little late.

## Traffic

```mermaid
flowchart LR
  dns[DNS] --> edge[CDN and WAF]
  edge --> lb[Cloud load balancer<br/>zonal health checks]
  lb --> gw[Gateway: Envoy, 3 replicas]
  gw -- "/api/*" --> api[crm-api Service]
  gw -- "/*" --> web[crm-web Service]
```

- TLS terminates at the gateway with certificates issued and renewed by
  cert-manager.
- The platform team owns the `Gateway`. The product team owns its `HTTPRoute`. Each
  can change its own without a ticket to the other.
- The gateway applies request timeouts (15 seconds), a retry on connection failure
  for idempotent methods, and a per-user rate limit.
- Static assets are cached at the CDN with content-hashed file names, so a UI
  release never serves a mixed version.

## Cluster lifecycle

- **Infrastructure as code.** Clusters, node pools, networks and managed services
  are defined in OpenTofu, in a separate repository with its own review process.
- **Upgrades.** Kubernetes minor versions are adopted one behind the newest, within
  60 days of release, on non-production first. Node pools are replaced, never
  patched in place.
- **Node images** are rebuilt weekly from the provider's hardened image, and nodes
  are recycled on a 14-day maximum lifetime so that patching is routine.
- **Add-ons** are versioned in Git and delivered by Argo CD, the same way as the
  application.
