# ADR 0001: Build a modular monolith, not microservices

**Status:** Accepted

## Context

The CRM has seven functional areas (accounts, contacts, deals, activities,
identity, search, integration). One product team of eight will build and run it.
Peak load is about 200 requests per second, and no area has a scaling profile very
different from the others, apart from background work.

Microservices solve organisational scaling: they let many teams ship
independently. They charge for it in network failure modes, distributed
transactions, versioned contracts between every pair of services, and a much larger
operational surface.

## Decision

Build one deployable API, `crm-api`, structured as modules with enforced
boundaries:

- Each module owns a database schema. No cross-schema queries.
- Modules call each other only through published interfaces.
- Cross-module side effects travel as domain events through the outbox.
- A test in CI fails the build when a boundary is crossed.

Background work runs from the same image in a separate deployment, `crm-worker`,
because its scaling signal (queue depth) and its tolerance for interruption differ
from the API's.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Microservices from day one | One team would own every service, so there is no independent-delivery benefit to pay for the complexity. A deal update that touches three modules would become a distributed transaction. |
| Unstructured monolith | Fast at first, then every change touches everything. Extraction later becomes a rewrite. |
| Serverless functions | Cold starts conflict with the latency target, and connection management against PostgreSQL adds a proxy tier. Good fit for the import jobs, and that can be revisited. |

## Consequences

- One pipeline, one image, one set of dashboards. A three-person platform team can
  run it.
- A deal update is one local transaction.
- All modules release together. A defect in one can block a release of another;
  feature flags and fast rollback reduce that cost.
- Boundaries hold only while the CI test is respected. That test is a required
  check and changes to it need architecture review.

## Revisit when

- A second product team is formed, or
- One module needs more than three times the replicas the others need, or
- One module needs a release cadence the others cannot keep.
