# Deployment manifests

Kustomize manifests for the application tier of the CRM.

```
deploy/
├── base/                 everything common to all environments
├── overlays/
│   ├── staging/          smaller autoscaling bounds, staging hostname
│   └── prod/             production image versions and workload identity
└── argocd/               the Argo CD Application that syncs production
```

Render an environment:

```sh
kubectl kustomize deploy/overlays/prod
```

## What the base contains

| File | Resources | Design reference |
| --- | --- | --- |
| `namespace.yaml` | Namespace with the `restricted` Pod Security level | [Security](../architecture/05-security-and-compliance.md#workload-hardening) |
| `priorityclasses.yaml` | `crm-interactive`, `crm-batch` | [Platform](../architecture/03-kubernetes-platform.md#scheduling-priority) |
| `quota.yaml` | ResourceQuota and LimitRange | [Platform](../architecture/03-kubernetes-platform.md#namespaces) |
| `serviceaccounts.yaml` | One identity per workload | [Security](../architecture/05-security-and-compliance.md#workloads) |
| `externalsecrets.yaml` | References to database and cache credentials | [Security](../architecture/05-security-and-compliance.md#secrets) |
| `crm-api.yaml`, `crm-web.yaml`, `crm-worker.yaml` | Deployments and Services | [Platform](../architecture/03-kubernetes-platform.md#workload-design) |
| `autoscaling.yaml` | HPA for the API, KEDA ScaledObject for workers | [Platform](../architecture/03-kubernetes-platform.md#autoscaling) |
| `pdb.yaml` | PodDisruptionBudgets | [Platform](../architecture/03-kubernetes-platform.md#availability) |
| `networkpolicy.yaml` | Default deny plus one rule per permitted flow | [Security](../architecture/05-security-and-compliance.md#network) |
| `httproute.yaml` | Gateway API route for the UI and the API | [Platform](../architecture/03-kubernetes-platform.md#traffic) |

## What the cluster must already provide

These are platform services, installed by the platform team from their own
repository:

- Gateway API with a `Gateway` named `public` in `gateway-system`
- External Secrets Operator with a `ClusterSecretStore` named `cloud-secret-manager`
- KEDA
- NATS JetStream in `crm-messaging`
- A CNI that enforces `NetworkPolicy`
- Metrics Server

## Limits of this sample

- The images `ghcr.io/zakaridev27/crm-api` and `crm-web` are not published. Build
  the API image from [`services/crm-api`](../services/crm-api/).
- The sample API has no worker mode, so the `crm-worker` Deployment shows the
  intended shape and would not start from the sample image.
- `10.20.40.0/24` in the network policies stands for the private subnet that holds
  the managed database and cache.
- CI renders both overlays with Kustomize and validates them against the
  Kubernetes and CRD schemas. They have not been applied to a cluster.
