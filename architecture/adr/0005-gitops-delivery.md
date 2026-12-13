# ADR 0005: Deliver with GitOps: Argo CD and Kustomize

**Status:** Accepted

## Context

The compliance requirement is that every production change is reviewed, traceable
and reversible, and that nobody has standing write access to production. The
delivery requirement is that any commit can reach production in under 30 minutes.

## Decision

- The desired state of every cluster is in Git. Argo CD runs in each cluster and
  continuously reconciles the cluster to it.
- Manifests are plain YAML composed with Kustomize: a base and one overlay per
  environment.
- CI builds and signs images and opens a pull request that changes an image digest.
  CI holds no cluster credentials.
- Promotion to production is a merge. Rollback is a revert.
- Third-party add-ons are installed from their upstream Helm charts through Argo
  CD, with values in Git.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Push-based deploys from CI (`kubectl apply` or `helm upgrade`) | CI needs production credentials, drift goes undetected, and the cluster's actual state is only knowable by asking it. |
| Flux | Equally sound. Argo CD was chosen for its UI, which helps a product team new to Kubernetes see what is deployed and why a sync failed. |
| Helm charts for our own services | Templating is more power than four workloads need. Kustomize overlays stay readable and diff cleanly in review. |

## Consequences

- The Git log is the change record. Audit evidence is a link.
- Rebuilding a cluster is: create it, install Argo CD, point it at the repository.
  This is what makes the DR plan in [document 6](../06-reliability-and-operations.md)
  achievable.
- Manual fixes in the cluster are reverted automatically. During an incident this
  can surprise people, so the runbook explains how to pause sync for one
  application and requires re-enabling it before the incident is closed.
- Secrets cannot be in Git. They are referenced through External Secrets.
