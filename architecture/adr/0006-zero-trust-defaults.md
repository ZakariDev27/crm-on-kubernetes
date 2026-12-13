# ADR 0006: Zero-trust defaults without a service mesh

**Status:** Accepted

## Context

The CRM holds personal and commercial data. A compromised pod must not be able to
reach other workloads, the database of another environment, or the internet. The
controls must be operable by a team of three.

## Decision

Apply these defaults to every application namespace, enforced by policy:

1. **Network:** default-deny ingress and egress. Each permitted flow is an explicit
   `NetworkPolicy` rule.
2. **Pods:** the `restricted` Pod Security level. Non-root, read-only root
   filesystem, no capabilities, default seccomp profile.
3. **Identity:** one service account per workload, mapped to a cloud identity with
   least privilege. No static credentials. Service account tokens are not mounted.
4. **Images:** signed in CI, verified at admission by Kyverno, referenced by
   digest.
5. **Transport:** TLS from client to gateway and from workloads to managed data
   stores.

Do not deploy a service mesh at this stage.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Service mesh with mutual TLS between all pods | The strongest in-cluster identity, plus traffic shifting and uniform telemetry. With four workloads on private nodes, the remaining risk it removes is small compared with the cost of running it. |
| Perimeter security only | A single compromised pod could reach everything. Not acceptable for this data. |
| Custom admission webhooks | More to build and maintain than Pod Security Admission plus Kyverno policies. |

## Consequences

- Traffic between pods inside the cluster is not encrypted, apart from what the
  network layer provides. Compensating controls: private nodes, default-deny
  policies, and encrypted connections to everything that stores data.
- Every new network flow needs a policy change, reviewed by pull request. This is
  friction by design.
- Policy is tested in CI against the rendered manifests, so a violation is caught
  before it reaches the cluster.

## Revisit when

- An auditor or customer requires encryption of all traffic in transit inside the
  cluster, or
- The number of services grows past roughly ten, or
- Progressive delivery with fine-grained traffic shifting becomes a requirement.

The likely choice then is a sidecar-less mesh, to keep the operating cost low.
