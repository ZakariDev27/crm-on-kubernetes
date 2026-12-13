# ADR 0002: Use managed PostgreSQL and keep state out of the cluster

**Status:** Accepted

## Context

The CRM's data is the business asset. The recovery targets are an RPO of 5 minutes
and an RTO of 60 minutes. The platform team has three people and none is a
full-time database administrator.

PostgreSQL can run inside Kubernetes with an operator such as CloudNativePG, which
handles failover, backup and upgrades well. It can also be consumed as a managed
service from the cloud provider.

## Decision

Use the cloud provider's managed PostgreSQL with a synchronous standby in a second
zone, continuous backup and a cross-region replica. Do the same for the cache.

Keep the Kubernetes cluster free of irreplaceable state. The only stateful workload
in the cluster is NATS JetStream, and its contents can be rebuilt from the outbox
table.

## Alternatives considered

| Option | Why not |
| --- | --- |
| CloudNativePG in the cluster | Capable and portable, but the team would own storage performance, backup verification, major-version upgrades and failover testing. It also ties database recovery to cluster recovery. |
| Self-managed PostgreSQL on virtual machines | All the work of the operator option with fewer tools. |
| A distributed SQL database | Solves multi-region writes, which is not a requirement. Adds cost and unfamiliar failure modes. |

## Consequences

- Losing a cluster is a redeploy from Git. No volume restore is involved, and no
  cluster backup tooling is needed.
- Failover, patching and backup are the provider's job, with a published SLA.
- The database is the largest line in the bill and the main point of provider
  coupling. The coupling is limited to operations: the application speaks standard
  PostgreSQL and uses no provider extensions.
- Failover causes a short write outage. The API design absorbs it with idempotent
  retries (see [document 2](../02-solution-architecture.md#api-design)).

## Revisit when

- A deployment must run on premises or in a sovereign cloud without a managed
  offering. CloudNativePG is then the chosen path, and the application needs no
  change.
- Database cost exceeds the cost of a database engineer.
