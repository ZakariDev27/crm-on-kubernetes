# 4. Data and integration

## Data stores

| Store | Holds | Durability role |
| --- | --- | --- |
| PostgreSQL | All business data, audit log, outbox, search indexes | **System of record.** The only store that must never lose data. |
| Object storage | Attachments, import files, exports, database backups | Durable. Versioned, with lifecycle rules. |
| Valkey | Cache, rate-limit counters, idempotency keys | Disposable. Can be emptied at any time. |
| NATS JetStream | Messages in flight between API and workers | Rebuildable. Unsent messages are replayed from the outbox. |

The practical consequence: backup and recovery planning concentrates on one
database and one bucket.

## Core data model

```mermaid
erDiagram
  ACCOUNT ||--o{ CONTACT : employs
  ACCOUNT ||--o{ DEAL : has
  ACCOUNT }o--|| TERRITORY : "belongs to"
  DEAL ||--o{ DEAL_STAGE_HISTORY : records
  DEAL }o--|| PIPELINE_STAGE : "is in"
  DEAL }o--|| APP_USER : "owned by"
  CONTACT ||--o{ ACTIVITY : "takes part in"
  DEAL ||--o{ ACTIVITY : about
  CONTACT ||--o{ CONSENT : gives
  APP_USER }o--o{ TERRITORY : covers
```

Conventions that apply to every table:

- UUIDv7 primary keys: unique without coordination and index-friendly because they
  sort by creation time.
- `created_at`, `updated_at`, `updated_by` and a `version` integer for optimistic
  concurrency.
- Soft delete is not used. Deletes are real, and history lives in the audit log.
- Columns holding personal data are tagged in a column comment, which generates the
  personal data inventory the DPO needs.

### Sizing

| Table | Rows at launch | Growth per year | Note |
| --- | --- | --- | --- |
| `account` | 400,000 | 5% | |
| `contact` | 5,000,000 | 8% | Trigram and full-text indexes |
| `deal` | 1,200,000 | 250,000 | |
| `activity` | 60,000,000 | 9,000,000 | Partitioned by month |
| `audit_log` | starts empty | 40,000,000 | Partitioned by month, append-only |

Estimated database size at launch is about 120 GB including indexes. The primary is
sized at 8 vCPU and 64 GB memory so the working set fits in memory.

### Partitioning and retention

`activity` and `audit_log` are range-partitioned by month. Old partitions are
detached and archived to object storage on a schedule: activity after seven years,
audit after the period the compliance policy sets. Dropping a partition is instant
and avoids the bloat that bulk deletes cause.

## Consistency

- **Within a request: one transaction.** A business change, its audit row and its
  outbox row commit together or not at all.
- **Across components: at-least-once delivery with idempotent consumers.** Every
  event carries an ID. Workers record processed IDs, so a redelivered message is a
  no-op.
- **Ordering** is guaranteed per aggregate (for example per deal) by using the
  aggregate ID as the stream subject.

### The outbox

```sql
CREATE TABLE platform.outbox (
  id            uuid PRIMARY KEY,
  aggregate     text        NOT NULL,   -- 'deal'
  aggregate_id  uuid        NOT NULL,
  event_type    text        NOT NULL,   -- 'deal.stage_changed'
  payload       jsonb       NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz
);
CREATE INDEX outbox_unpublished ON platform.outbox (created_at)
  WHERE published_at IS NULL;
```

The relay selects unpublished rows with `FOR UPDATE SKIP LOCKED`, publishes them and
sets `published_at`. If the broker is down the rows wait. Two alerts watch this
table: the age of the oldest unpublished row and the count of unpublished rows. See
[ADR 0003](adr/0003-transactional-outbox.md).

## Search

PostgreSQL full-text search over a `search_document` column maintained by triggers,
plus trigram indexes for partial and misspelled names. Queries run against a read
replica once one exists, so search load never competes with writes.
[ADR 0004](adr/0004-postgres-full-text-search.md) sets the point at which a
dedicated search engine is justified.

## Integration

| System | Direction | Pattern | Failure behaviour |
| --- | --- | --- | --- |
| Identity provider | Inbound | OIDC authorisation code flow with PKCE; groups in token claims | Existing sessions continue until token expiry |
| Email and calendar | Both | Worker polls the provider's change feed per user; sends through its API | Sync pauses and resumes from the last cursor |
| ERP: customer master | Inbound | Nightly file to object storage, then an import job; changes during the day through an ERP webhook | Import is idempotent and can be rerun |
| ERP: deals won | Outbound | `deal.won` event, worker calls the ERP API | Retried with backoff; dead-letter queue after 24 hours with an alert |
| Data warehouse | Outbound | Logical replication from a read replica into the warehouse's ingestion service | Replication slot lag is alerted on |
| Third parties | Outbound | Signed webhooks with retry | Per-endpoint circuit breaker |

Rules for every integration:

1. **No synchronous calls to other systems on a user request.** A slow ERP must
   never make the CRM slow. The API writes to the outbox and a worker makes the
   call.
2. **Timeouts, retries with jitter and a circuit breaker** on every outbound call.
3. **A dead-letter queue with an owner.** A message that fails for 24 hours pages
   nobody but creates a ticket for the integration owner.
4. **Contracts are versioned.** Event schemas are stored in the repository and
   checked for backward compatibility in CI.

## Schema migrations

- Migrations are forward-only SQL files in the application repository, applied by a
  Kubernetes `Job` that Argo CD runs as a pre-sync hook.
- Every change follows expand and contract: add the new shape, deploy code that
  writes both, backfill, deploy code that reads the new shape, then remove the old
  one in a later release. The previous version of the application always works
  against the current schema, which is what makes rollback safe.
- Migrations run with a lock timeout so a blocked `ALTER TABLE` fails fast instead
  of queueing behind a long transaction and stalling the application.

## Data protection

- **Residency.** All stores are in EU regions.
- **Encryption.** At rest with provider-managed keys held in the key management
  service; in transit with TLS everywhere, including to the database.
- **Right of access and erasure.** An erasure request starts a workflow that
  anonymises the contact, removes them from search documents, deletes attachments
  and writes a completion record. Backups age out within the retention period, and
  a restore procedure reapplies erasures recorded since the backup was taken.
- **Non-production data** is generated or masked. Production data is never copied
  to other environments.
