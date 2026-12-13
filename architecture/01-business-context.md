# 1. Business context and requirements

## Why Tidewater is building this

Tidewater sells industrial supplies to about 400,000 business accounts through a
field sales team, an inside sales team and a service desk. Customer knowledge is
split across an end-of-life on-premises CRM, shared spreadsheets and individual
inboxes. Three problems follow from that:

- **Forecasts are late and disputed.** Pipeline is assembled by hand every Friday.
- **Service cannot see sales context**, and sales cannot see open service cases.
- **The old system cannot be patched** after its support ends, which is an audit
  finding with a deadline.

A packaged SaaS CRM was evaluated and rejected for this scenario because Tidewater's
quoting rules and ERP integration would need more customisation than the product
allows, and per-seat cost at 1,200 users exceeds the cost of a small product team.
That trade-off is specific to Tidewater. For most companies of this size, buying is
the right answer, and this design should not be read as an argument against it.

## Stakeholders and what they need

| Stakeholder | Concern | How the design answers it |
| --- | --- | --- |
| VP Sales | A forecast she can trust on Monday morning | One pipeline of record, stage history kept for every deal |
| Head of Service | Sales context on every case | Shared account and contact model, activity timeline |
| CFO | Predictable run cost, no surprise licence growth | Open-source platform components, cost per user tracked monthly |
| CISO | Access control, audit trail, patchable stack | SSO, record-level access, immutable audit log, automated patching |
| Data protection officer | GDPR rights can be exercised | Personal data inventory, erasure workflow, EU data residency |
| Platform team | A system three people can run | Managed control plane and data stores, GitOps, few moving parts |
| Product team | Ship weekly without a release weekend | One deployable, trunk-based delivery, zero-downtime rollouts |

## Functional scope

In the first release:

- Accounts, contacts, deals and a pipeline with configurable stages
- Activity timeline: calls, meetings, emails, notes and tasks
- Email and calendar sync with the corporate mail platform
- Lead scoring and territory-based assignment
- Search across accounts, contacts and deals
- Bulk import and export
- Reporting feeds to the data warehouse

Out of scope for the first release: marketing automation, quoting, a customer
portal and a mobile app. The architecture leaves room for each (see the roadmap in
[document 7](07-delivery-cost-roadmap.md)).

## Quality attribute requirements

These are the measurable targets the design is tested against. Each one names the
scenario that proves it.

| Attribute | Requirement | Proving scenario |
| --- | --- | --- |
| Availability | 99.9% monthly for interactive use (about 43 minutes of downtime a month) | Loss of one zone during business hours causes no user-visible outage beyond in-flight request retries |
| Performance | p95 API latency under 400 ms at 200 requests per second | Load test at 1.5 times forecast peak holds the target |
| Scalability | Five times normal load absorbed without manual action | Month-end spike triggers autoscaling and stays within the latency target after scale-out |
| Recoverability | RPO 5 minutes, RTO 60 minutes for regional loss | Quarterly DR exercise restores service in the second region from Git and database backups |
| Security | No standing human access to production; all access through SSO | Access review shows zero long-lived credentials |
| Deployability | Any commit can reach production in under 30 minutes with no downtime | Rolling update under load shows zero failed requests |
| Operability | A three-person platform team can run it | Fewer than two pages per week outside business hours |
| Data protection | Erasure request completed within 30 days, usually same day | Erasure workflow test removes or anonymises a contact across all stores |

## Constraints

- **Cloud first, one provider, not locked in.** The design uses managed Kubernetes,
  PostgreSQL and object storage. Each has an equivalent on the three major clouds
  and can be self-hosted. Provider-specific features are confined to the
  infrastructure layer.
- **EU data residency.** Primary and DR regions are both in the EU.
- **Corporate identity provider is the only source of identity.**
- **Small team.** Every component added must justify its operating cost.

## Assumptions to validate

| Assumption | Why it matters | How to validate |
| --- | --- | --- |
| Peak is 400 concurrent users generating about 200 requests per second | Sizes the API tier | Instrument the pilot group, then load test |
| One `crm-api` pod serves 25 requests per second at its CPU request | Sets replica counts and autoscaling bounds | Load test a single pod |
| Write volume stays under 150 transactions per second | Keeps PostgreSQL on a single primary | Pilot telemetry |
| Email sync is the largest source of background work | Sizes the worker pool and queue | Measure during pilot |

## Principles

1. **Buy the undifferentiated, build the differentiating.** Managed control plane,
   managed database, managed identity. Custom code only for the CRM itself.
2. **Stateless by default.** Anything in the cluster can be deleted and recreated.
3. **Boring technology first.** PostgreSQL does relational data, search and the
   outbox until a measurement says it cannot.
4. **Secure by default, exceptions by pull request.**
5. **Every decision is written down** with the alternatives it beat. See the
   [decision records](adr/).
