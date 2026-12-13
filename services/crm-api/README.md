# crm-api (sample)

A small sample of the CRM API with no dependencies. It keeps data in memory and
exists so the manifests in [`deploy/`](../../deploy/) run something with the
behaviour the platform design depends on.

| Endpoint | Purpose |
| --- | --- |
| `GET /healthz` | Liveness and startup probe. Does not check dependencies. |
| `GET /readyz` | Readiness probe. Returns 503 while starting and after `SIGTERM`. |
| `GET /metrics` | Prometheus metrics: request counts, duration, outbox backlog. |
| `GET /api/v1/accounts` | List accounts. |
| `GET /api/v1/deals` | List deals. |
| `POST /api/v1/deals` | Create a deal. |
| `GET /api/v1/deals/{id}` | Read a deal. Returns an `ETag`. |
| `PATCH /api/v1/deals/{id}` | Change a deal's stage. Honours `If-Match`. |

```sh
node server.js
curl -s localhost:8080/api/v1/deals
curl -s -X PATCH localhost:8080/api/v1/deals/deal-1 \
  -H 'content-type: application/json' -d '{"stage":"negotiation"}'
npm test
```

On `SIGTERM` the service fails readiness, waits `SHUTDOWN_DELAY_MS` (10 seconds by
default) for the gateway to stop routing to it, finishes open requests and exits.

What the real service adds: PostgreSQL with row-level security, the outbox relay to
NATS JetStream, JWT validation and OpenTelemetry tracing.
