# 6. Reliability and operations

## Service level objectives

| SLI | Objective | Window | Measured at |
| --- | --- | --- | --- |
| Availability: share of API requests that do not return a 5xx | 99.9% | 30 days | Gateway |
| Latency: share of API requests answered within 400 ms | 95% | 30 days | Gateway |
| Freshness: share of background jobs completed within 60 seconds | 99% | 30 days | Worker |
| Durability: committed transactions lost | 0 | Always | Database |

An availability objective of 99.9% leaves an error budget of about 43 minutes a
month. The budget is the release policy: while there is budget left, the team ships
freely. When it is spent, changes are limited to reliability work until the window
recovers.

### Alerting

Pages are tied to error-budget burn, not to causes:

| Alert | Condition | Response |
| --- | --- | --- |
| Fast burn | 2% of the monthly budget consumed in 1 hour | Page |
| Slow burn | 10% of the monthly budget consumed in 3 days | Ticket |
| Outbox stalled | Oldest unpublished event older than 5 minutes | Page |
| Database failover | Primary changed | Notify; page if not healthy within 5 minutes |
| Certificate expiry | Less than 14 days left | Ticket |

Cause-based signals (CPU, memory, pod restarts) go to dashboards. They explain a
page; they do not create one.

## Failure modes

How the system behaves when each part fails, and what the user sees.

| Failure | Detection | Automatic response | User impact | Recovery time |
| --- | --- | --- | --- | --- |
| One API pod crashes | Readiness and liveness probes | Removed from the gateway; replaced by its ReplicaSet | None; the gateway retries the connection | Seconds |
| One node fails | Node heartbeat | Pods rescheduled onto other nodes | None | About a minute |
| One zone fails | Load balancer and node health | Traffic shifts to two zones; pods rescheduled; interactive pods preempt batch; node autoscaler adds capacity | Brief latency rise; background jobs delayed | Minutes to full capacity |
| Database primary fails | Managed service health check | Standby in another zone is promoted | Writes fail for the failover period and are retried by the client with the same idempotency key; reads continue from cache where possible | Typically 1 to 2 minutes |
| NATS loses quorum | Broker health and outbox age alert | Events accumulate in the outbox; the relay drains them when the broker returns | None for interactive use; lead scores and sync delayed | Until the broker recovers |
| Valkey unavailable | Client errors | API bypasses the cache and reads the database; rate limiting fails open at the API and stays enforced at the gateway | Slower responses | Until the cache recovers |
| ERP or mail platform down | Circuit breaker opens | Jobs retried with backoff, then dead-lettered | Sync delayed; CRM fully usable | Until the dependency recovers |
| Bad release | Rollout health checks and error-budget burn | Rollout stops because new pods never become ready; otherwise revert the commit | None when new pods fail readiness, because old pods keep serving (`maxUnavailable: 0`) | Minutes |
| Region lost | Synthetic checks from outside the region | Manual decision, then the DR runbook | Outage | Within the 60-minute RTO |

The first seven rows can be tried in the [live demo](https://zakaridev27.github.io/crm-on-kubernetes/).

## Backup and disaster recovery

### What is backed up

| Data | Method | Recovery point |
| --- | --- | --- |
| PostgreSQL | Continuous write-ahead log archiving and daily base backups, copied to the DR region | 5 minutes or better |
| Object storage | Versioning and cross-region replication | Minutes |
| Cluster state | Not backed up. It is rebuilt from Git. | Last merged commit |
| Secrets | Replicated by the secret manager to the DR region | Near zero |

There is no cluster backup tool in this design because there is nothing in the
cluster to back up. NATS streams are rebuilt from the outbox, and the cache is
disposable. [ADR 0002](adr/0002-managed-postgresql.md) explains the trade.

### Regional recovery runbook

Target: service restored within 60 minutes.

| Step | Action | Budget |
| --- | --- | --- |
| 1 | Incident commander declares a regional failover | 10 min |
| 2 | Promote the cross-region database replica | 5 min |
| 3 | Apply the infrastructure code for `prod-eu-2` to create the cluster and node pools | 20 min |
| 4 | Bootstrap Argo CD; it syncs platform add-ons and the application from Git | 10 min |
| 5 | Verify with synthetic checks, then switch DNS | 5 min |
| 6 | Confirm with users; drain the outbox backlog | 10 min |

The DR cluster is created on demand to save cost, which is why step 3 exists. If
the business later tightens the RTO to 15 minutes, the change is to keep a
scaled-down cluster running in the second region. That is a cost decision, and the
architecture does not need to change.

The runbook is exercised every quarter against a copy of production data.
An untested recovery plan is treated as no plan.

## Observability

| Signal | Collected by | Used for |
| --- | --- | --- |
| Metrics | Prometheus scraping `/metrics`; RED metrics per route, USE metrics per pod | SLOs, autoscaling, capacity |
| Logs | Structured JSON to stdout, shipped to Loki | Debugging, audit support |
| Traces | OpenTelemetry SDK, sampled at the gateway, stored in Tempo | Following one request across API, database and worker |
| Synthetic checks | Scripted sign-in and deal update from outside the cloud, every minute | Detecting what internal monitoring cannot see |

Every log line and span carries the request ID and, when present, the user and
tenant identifiers, so a support question about one user's failed save is one
query. Personal data is never logged; the logger redacts known field names and CI
fails on new fields that match the personal data inventory.

## Operating model

- **On call:** one engineer from a rotation across the product and platform teams,
  business hours plus a pager for fast-burn alerts.
- **Incident reviews** are blameless, written within five working days, and end
  with actions that have owners.
- **Game days** each quarter rehearse one failure mode from the table above in
  production, during business hours, with the on-call engineer leading.
- **Runbooks** live next to the alert definitions, and every page links to one.
- **Capacity review** monthly: headroom at peak, database growth against plan, cost
  per active user.
