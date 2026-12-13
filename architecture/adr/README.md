# Architecture decision records

Each record states the context, the decision, the alternatives it beat and the
consequences, including the ones that hurt. A record is never edited after it is
accepted. A change of mind is a new record that supersedes the old one.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-modular-monolith.md) | Build a modular monolith, not microservices | Accepted |
| [0002](0002-managed-postgresql.md) | Use managed PostgreSQL and keep state out of the cluster | Accepted |
| [0003](0003-transactional-outbox.md) | Publish all events through a transactional outbox | Accepted |
| [0004](0004-postgres-full-text-search.md) | Use PostgreSQL for search until measurements say otherwise | Accepted |
| [0005](0005-gitops-delivery.md) | Deliver with GitOps: Argo CD and Kustomize | Accepted |
| [0006](0006-zero-trust-defaults.md) | Zero-trust defaults without a service mesh | Accepted |
