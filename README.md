# CRM on Kubernetes

A reference architecture for running a custom-built CRM on Kubernetes, written from
the seat of the chief IT architect: the business drivers, the decisions and their
trade-offs, the platform design, and the manifests that implement it.

**Live demo: <https://zakaridev27.github.io/crm-on-kubernetes/>**

The demo is a working CRM (pipeline, accounts, contacts, activity) next to a view of
the platform underneath it. Move a deal and watch the request cross the gateway, the
API, the database and the job queue. Then fail a zone, send a load spike or ship a
release and watch the platform absorb it.

> The demo runs entirely in the browser. The cluster behaviour is a simulation of
> this design, with timings compressed about ten times. There is no live cluster
> behind the page.

## The scenario

Tidewater is a fictional B2B distributor that is replacing a patchwork of
spreadsheets and an end-of-life CRM with a system it owns. The numbers below are the
planning assumptions the design is sized against.

| Driver | Target |
| --- | --- |
| Users | 1,200 named, 400 concurrent at peak |
| Data | 5 million contacts, 400,000 accounts, 7 years of activity history |
| Availability | 99.9% monthly for the interactive tier |
| Latency | 95% of API requests under 400 ms |
| Recovery | RPO 5 minutes, RTO 60 minutes for loss of a region |
| Compliance | GDPR; SOC 2 controls for access, change and audit |
| Team | One product team of 8 and a platform team of 3 |

## Architecture at a glance

```mermaid
flowchart LR
  user([Sales and service users]) --> cdn[CDN and WAF]
  cdn --> gw

  subgraph cluster[Managed Kubernetes, one region, three zones]
    gw[Gateway API<br/>Envoy] --> web[crm-web<br/>static UI]
    gw --> api[crm-api<br/>modular monolith]
    api -- outbox relay --> nats[(NATS JetStream)]
    nats --> worker[crm-worker<br/>async jobs]
  end

  api --> pg[(Managed PostgreSQL<br/>primary and standby)]
  api --> cache[(Managed Valkey<br/>cache and rate limits)]
  worker --> pg
  worker --> ext[Email, calendar, ERP,<br/>data warehouse]
  idp[Corporate IdP<br/>OIDC] -. sign-in .-> gw
  pg -. continuous backup .-> dr[(DR region<br/>replica and backups)]
```

Five decisions shape everything else:

1. **A modular monolith, not microservices.** One team owns the product. One
   deployable with enforced module boundaries gives them the scaling they need
   without a distributed system to operate. ([ADR 0001](architecture/adr/0001-modular-monolith.md))
2. **State lives outside the cluster.** PostgreSQL and the cache are managed
   services. The cluster holds nothing that cannot be rebuilt from Git, which turns
   cluster loss into a redeploy rather than a restore. ([ADR 0002](architecture/adr/0002-managed-postgresql.md))
3. **Every asynchronous effect goes through a transactional outbox.** The database
   is the single source of truth, and the message broker is allowed to fail. ([ADR 0003](architecture/adr/0003-transactional-outbox.md))
4. **Git is the only way to change production.** Argo CD reconciles the cluster to
   this repository, and nobody holds standing write access to it. ([ADR 0005](architecture/adr/0005-gitops-delivery.md))
5. **Zero-trust defaults inside the cluster.** Default-deny networking, restricted
   pod security, workload identity and signed images. ([ADR 0006](architecture/adr/0006-zero-trust-defaults.md))

## What is in this repository

| Path | Contents |
| --- | --- |
| [`architecture/`](architecture/) | The design, in seven short documents, and the decision records |
| [`deploy/`](deploy/) | Kustomize base and a production overlay for the application tier |
| [`services/crm-api/`](services/crm-api/) | A small, dependency-free sample of the API with health, readiness and metrics endpoints |
| [`docs/`](docs/) | The live demo site, served by GitHub Pages |

### Reading order

1. [Business context and requirements](architecture/01-business-context.md)
2. [Solution architecture](architecture/02-solution-architecture.md)
3. [Kubernetes platform](architecture/03-kubernetes-platform.md)
4. [Data and integration](architecture/04-data-and-integration.md)
5. [Security and compliance](architecture/05-security-and-compliance.md)
6. [Reliability and operations](architecture/06-reliability-and-operations.md)
7. [Delivery, cost and roadmap](architecture/07-delivery-cost-roadmap.md)

Decision records are in [`architecture/adr/`](architecture/adr/).

## Try it

Run the demo site locally:

```sh
python3 -m http.server 8000 --directory docs
# open http://localhost:8000
```

Run the sample API (Node 20 or later, no packages to install):

```sh
node services/crm-api/server.js
curl localhost:8080/readyz
curl localhost:8080/api/v1/deals
```

Render the production manifests:

```sh
kubectl kustomize deploy/overlays/prod
```

## Status and limits

This is a design, not a production system, and it says where it stops:

- The manifests are rendered with Kustomize and schema-validated in CI. They have
  not been applied to a cloud cluster, and the capacity figures are planning assumptions that a load test
  must confirm.
- `crm-api` is a sample that keeps data in memory. It exists so the manifests deploy
  something real with correct probes and shutdown behaviour. The PostgreSQL schema
  in the data document is the target, not what the sample uses.
- Tidewater, its people and its customers are invented.

## Author

ZakariDev27

## License

[MIT](LICENSE)
