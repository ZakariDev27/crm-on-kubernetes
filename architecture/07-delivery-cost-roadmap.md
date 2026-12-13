# 7. Delivery, cost and roadmap

## Delivery pipeline

```mermaid
flowchart LR
  dev[Developer] -- pull request --> main[main branch]
  main --> ci[CI: test, build,<br/>scan, sign]
  ci --> bump[Pull request:<br/>new image digest in deploy/]
  bump --> stg[Argo CD syncs staging]
  stg --> checks[Smoke and contract tests]
  checks --> promote[Promote: merge to the prod overlay]
  promote --> prod[Argo CD syncs production]
  prod --> verify[Rollout health and SLO check]
```

- **Trunk-based development.** Short-lived branches, feature flags for unfinished
  work, a release whenever main is green.
- **CI never touches the cluster.** It produces a signed image and a pull request.
  Argo CD, running inside the cluster, pulls the change. No cluster credential
  exists outside the cluster.
- **Promotion is a Git merge.** What runs in production is what the `prod` overlay
  on the main branch says, and the Git log is the change record auditors ask for.
- **Rollback is `git revert`.** Database migrations follow expand and contract (see
  [document 4](04-data-and-integration.md#schema-migrations)), so the previous
  image always works with the current schema.
- **Drift is corrected automatically.** Argo CD self-heals manual changes and
  reports them.

### Environments

| Environment | Cluster | Data | Deployed |
| --- | --- | --- | --- |
| Preview | `nonprod-eu-1`, one namespace per pull request | Generated | On every pull request; removed on merge |
| Staging | `nonprod-eu-1` | Generated, production-like volume | On every merge to main |
| Production | `prod-eu-1` | Real | On promotion |

### Quality gates

| Gate | Blocks |
| --- | --- |
| Unit and module-boundary tests | Merge |
| Contract tests against the OpenAPI specification | Merge |
| Image scan: critical vulnerabilities with a fix available | Merge |
| Manifest validation and policy checks on the rendered output | Merge |
| Smoke tests in staging | Promotion |
| Error budget remaining | Promotion of non-reliability changes |

## Capacity and cost

Dollar figures depend on provider, region and commitments, so this section gives
the resource footprint that drives them.

### Production footprint at rest

| Item | Quantity | Size |
| --- | --- | --- |
| Kubernetes control plane | 1 | Managed |
| `system` nodes | 3 | 4 vCPU, 16 GB |
| `app` nodes | 6 | 4 vCPU, 16 GB |
| `worker` nodes (spot) | 1 to 2 typical | 4 vCPU, 16 GB |
| PostgreSQL primary and standby | 2 | 8 vCPU, 64 GB, 500 GB storage |
| Valkey | 2 | 2 vCPU, 8 GB |
| Object storage | | About 2 TB including backups |
| Load balancer, CDN, WAF, NAT | | Usage-based |

### Cost levers, in the order to pull them

1. **Commit to the steady base.** System nodes, six app nodes and the database run
   all year; a one-year commitment on them is the largest single saving.
2. **Spot capacity for workers.** Already in the design.
3. **Scale non-production to zero** outside working hours.
4. **Right-size from measurements.** Requests are reviewed monthly against actual
   usage, using recommendations from the vertical autoscaler in advisory mode.
5. **Tiered storage** for archived partitions and old backups.

The measure reported to the CFO is **cost per active user per month**, split into
platform and data, tracked from the first pilot.

## Roadmap

| Phase | Outcome | Architecture work |
| --- | --- | --- |
| 0. Foundations (6 weeks) | Clusters, delivery pipeline and observability exist; a hello-world service ships through them | Infrastructure code, Argo CD, gateway, policy, SLO tooling |
| 1. Pilot (3 months) | 50 inside-sales users on accounts, contacts, deals and activity | Core modules, SSO, record-level access, ERP customer import |
| 2. Rollout (3 months) | All 1,200 users; the old CRM is switched off | Data migration, email and calendar sync, lead scoring, load test, first DR exercise |
| 3. Insight (ongoing) | Forecasting and reporting | Warehouse feed, read replica, forecast rollups |
| 4. Extend (as demanded) | Quoting, customer portal, mobile | Extract modules into services only where measured need appears |

### Migration from the old CRM

- Run both systems in parallel for the pilot group, with a nightly one-way sync
  from old to new.
- Migrate by sales region. Each cutover is a weekend import, a reconciliation
  report signed off by the regional manager, and read-only access to the old system
  for 30 days.
- The old system is decommissioned only after the last region's reconciliation.

## Risks

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Capacity assumptions are wrong | Medium | Medium | Load test in phase 2 before rollout; autoscaling bounds leave three times headroom |
| Data quality in the old CRM delays migration | High | High | Start profiling and cleansing in phase 0; region-by-region cutover limits the blast radius |
| Platform team of three is a key-person risk | Medium | High | Managed services wherever possible; runbooks; product engineers join the on-call rotation |
| Module boundaries erode | Medium | Medium | Boundary tests in CI; architecture review of any cross-module change |
| Scope grows toward a full SaaS-CRM feature set | High | Medium | Product owner holds a published scope; a buy option is re-evaluated yearly |
| Kubernetes skills gap | Medium | Medium | Golden-path templates so product engineers rarely write raw manifests; training budget |

## Governance

- **Architecture decisions** are recorded as ADRs in this repository and reviewed
  by pull request. Anyone can propose one.
- **A lightweight architecture review** is required for a new data store, a new
  external dependency, a new deployable or a change to a module boundary. Nothing
  else needs one.
- **Fitness functions** turn the principles into tests: module boundaries, p95
  latency in staging, image age, policy compliance of rendered manifests. A
  principle that is not tested is treated as an aspiration.
- **Technology radar** reviewed twice a year: what to adopt, hold or retire.
