# ADR 0003: Publish all events through a transactional outbox

**Status:** Accepted

## Context

Many user actions have follow-on effects: recalculating a lead score, syncing to
the ERP, sending a webhook. These must not slow the user's request, must not be
lost, and must not happen for a change that was rolled back.

Writing to the database and publishing to a broker are two operations. Without
care, a crash between them either loses the event or publishes an event for a
change that never committed.

## Decision

The API writes an outbox row in the same database transaction as the business
change. A relay publishes unpublished rows to NATS JetStream and then marks them as
published. Consumers are idempotent, keyed on the event ID.

The relay runs inside `crm-api` behind a database advisory lock, so exactly one
instance is active and there is no extra deployable.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Publish directly from the request handler | Dual-write problem: lost or phantom events on failure. Also makes the broker a hard dependency of every write. |
| Change data capture from the write-ahead log | Sound, and a likely later step, but it adds a connector to run and exposes table structure as the event contract. |
| Use PostgreSQL itself as the queue | Works at this volume. Rejected because fan-out to several consumers and per-consumer replay are simpler on a broker, and worker autoscaling needs a queue-depth metric KEDA can read directly. |

## Consequences

- The broker can be down without affecting users. Events wait in the outbox, and
  the backlog drains when the broker returns.
- Delivery is at-least-once, so every consumer must be idempotent. This is a
  standing review item for any new consumer.
- Events are delayed by the relay's polling interval, about 200 ms. Acceptable for
  every current consumer.
- The outbox table needs housekeeping: published rows are deleted after seven days.
- Two alerts guard the pattern: age of the oldest unpublished row, and count of
  unpublished rows.
