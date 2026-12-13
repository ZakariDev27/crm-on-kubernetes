# 2. Solution architecture

## System context

```mermaid
flowchart TB
  sales([Sales and service users])
  admin([CRM administrators])
  crm[[Tidewater CRM]]
  idp[Corporate identity provider]
  mail[Email and calendar platform]
  erp[ERP]
  dwh[Data warehouse]

  sales --> crm
  admin --> crm
  crm -- OIDC sign-in, group claims --> idp
  crm -- sync mail and meetings --> mail
  erp -- customer master, orders, credit status --> crm
  crm -- deals won --> erp
  crm -- change data --> dwh
```

## Containers

The system is four deployables and three data stores.

| Component | Type | Responsibility | Scaling |
| --- | --- | --- | --- |
| `crm-web` | Static single-page app served by nginx | The user interface | 3 replicas, one per zone; cached at the CDN |
| `crm-api` | Stateless HTTP service | All business logic and data access | 6 to 24 replicas on CPU utilisation |
| `crm-worker` | Queue consumer, same image as the API | Email sync, lead scoring, imports, exports, outbound webhooks | 2 to 12 replicas on queue depth |
| `outbox-relay` | Runs inside `crm-api` behind a leader lock | Publishes committed outbox rows to the broker | One active relay at a time |
| PostgreSQL | Managed, primary plus synchronous standby in another zone | System of record, full-text search, outbox | Vertical; read replica when needed |
| Valkey | Managed, replicated | Cache, rate-limit counters, idempotency keys | Managed |
| NATS JetStream | 3-node cluster in Kubernetes | Durable work queue between API and workers | Fixed at 3 |

### Request flow: a user moves a deal to a new stage

```mermaid
sequenceDiagram
  participant B as Browser
  participant G as Gateway
  participant A as crm-api
  participant P as PostgreSQL
  participant N as NATS
  participant W as crm-worker

  B->>G: PATCH /api/deals/42 (bearer token)
  G->>A: Route, validate JWT, rate limit
  A->>P: BEGIN
  A->>P: UPDATE deal, INSERT stage_history, INSERT audit_log
  A->>P: INSERT outbox (deal.stage_changed)
  A->>P: COMMIT
  A-->>B: 200 OK
  A->>N: Relay publishes outbox row, marks it sent
  N->>W: deal.stage_changed
  W->>P: Recalculate lead score, update forecast rollup
```

The user gets a response as soon as the transaction commits. Everything that can
happen later does happen later, and nothing is lost if the broker or the workers are
down at the time, because the event is already in the database.

## Inside `crm-api`: a modular monolith

One process, one image, one deployment. Inside it, modules with enforced boundaries:

```
crm-api
├── accounts      companies, hierarchies, territories
├── contacts      people, consent, communication preferences
├── deals         pipeline, stages, forecast
├── activities    timeline, tasks, email and meeting records
├── identity      users, roles, record-level access rules
├── search        full-text queries over the other modules' read models
├── integration   ERP, mail, webhooks, import and export
└── platform      outbox, audit, feature flags, health
```

Rules that keep it modular:

- A module exposes a public interface. Other modules call that interface and never
  touch its tables.
- Each module owns a PostgreSQL schema. Cross-schema joins are a build failure,
  checked by an architecture test in CI.
- Modules communicate asynchronously through domain events in the outbox.

These rules mean a module can be extracted into its own service later by changing
its interface from an in-process call to a network call. Extraction happens when
there is a measured reason: a module needs a different scaling profile, a different
release cadence, or a different team. [ADR 0001](adr/0001-modular-monolith.md) has
the reasoning.

## API design

- REST over HTTPS with JSON, versioned in the path (`/api/v1/...`).
- OpenAPI specification is the contract. The UI client and contract tests are
  generated from it.
- Cursor pagination everywhere. No unbounded list endpoints.
- Writes accept an `Idempotency-Key` header. The key is stored in Valkey for 24
  hours, so a retried write is safe. This is what makes client retries during a
  database failover harmless.
- Optimistic concurrency through `ETag` and `If-Match`. Two people editing the same
  deal get a conflict instead of a silent overwrite.
- Errors follow RFC 9457 problem details.

## Technology choices

| Concern | Choice | Reason |
| --- | --- | --- |
| Orchestration | Managed Kubernetes | Control plane run by the provider; the team runs workloads only |
| Ingress | Gateway API with Envoy Gateway | The current standard routing API; role split between platform and app teams |
| Database | Managed PostgreSQL | Relational data, full-text search and the outbox in one well-understood engine |
| Cache | Managed Valkey | Open-source and wire-compatible with the Redis clients the team knows |
| Messaging | NATS JetStream | Small operational footprint; durable streams; runs well on three small pods |
| Autoscaling | HPA for the API, KEDA for workers | CPU is the right signal for request serving; queue depth for background work |
| Delivery | Argo CD and Kustomize | Pull-based, auditable, no cluster credentials in CI |
| Secrets | External Secrets Operator with the cloud secret manager | Secrets never live in Git; rotation without redeploying |
| Policy | Pod Security Admission and Kyverno | Built-in baseline plus image signature verification |
| Observability | OpenTelemetry, Prometheus, Grafana, Loki, Tempo | Vendor-neutral instrumentation; backends can be swapped for a managed service |

## What was deliberately left out

- **A service mesh.** With four workloads, NetworkPolicy plus TLS at the gateway
  covers the requirement. A mesh is the right answer once there are many services
  and mutual TLS between them is a compliance requirement. See
  [ADR 0006](adr/0006-zero-trust-defaults.md).
- **A dedicated search cluster.** PostgreSQL full-text search with trigram indexes
  handles 5 million contacts. [ADR 0004](adr/0004-postgres-full-text-search.md)
  records the threshold at which that changes.
- **Kafka.** Throughput is in the tens of events per second. A streaming platform
  would be the largest thing in the cluster for the smallest job.
- **Multi-region active-active.** The availability target is 99.9%, which three
  zones in one region meet. Active-active would multiply cost and complexity to buy
  availability nobody has asked for.
