# ADR 0004: Use PostgreSQL for search until measurements say otherwise

**Status:** Accepted

## Context

Users search accounts, contacts and deals by name, email, phone and free text. The
largest set is 5 million contacts. Expected search load is under 20 queries per
second. Results must respect record-level access.

## Decision

Implement search with PostgreSQL full-text search (`tsvector` with GIN indexes)
plus trigram indexes for partial and fuzzy matching. Search queries go through the
same row-level security as every other query, so access rules cannot drift between
the database and a search index.

## Alternatives considered

| Option | Why not |
| --- | --- |
| OpenSearch or Elasticsearch | Better relevance tuning and faceting, but a second stateful cluster to run, a pipeline to keep it in sync, and access rules to reimplement in the index. |
| A hosted search service | Sends personal data to another processor, which adds a data protection review, and still needs sync and access filtering. |

## Consequences

- No new infrastructure, no sync lag, no second place for access control bugs.
- Relevance ranking is basic. Acceptable for lookup-style search, which is what CRM
  users mostly do.
- Search competes with transactional load on the primary until a read replica is
  added in phase 3.

## Revisit when

Any one of these is measured:

- p95 search latency above 300 ms after index tuning
- Search exceeds 25% of primary database CPU
- Product needs faceted search, synonyms or cross-language stemming

The `search` module's interface hides the implementation, so the change would be
contained in that module.
