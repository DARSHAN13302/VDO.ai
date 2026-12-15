# VDO.ai FFprobe worker on Kubernetes

This is an **optional deployment target for the separate FFprobe worker only**. It does not deploy the React frontend or AppDeploy backend. Those remain hosted by AppDeploy unless a separate migration is deliberately planned.

## Prerequisites

- A supported Kubernetes cluster, preferably a managed control plane.
- A CNI plugin that enforces Kubernetes NetworkPolicy.
- An ingress controller matching the `ingressClassName` and namespace selector in `base/ingress.yaml` (the defaults assume ingress-nginx in namespace `ingress-nginx`).
- A TLS certificate stored as secret `vdoai-worker-tls`, or a reviewed cert-manager issuer configuration.
- A default StorageClass that supports ReadWriteOnce PVCs and volume ownership for `fsGroup: 10001`.
- A reviewed worker container image in a trusted registry. The placeholder image in the Deployment must be replaced; use an immutable sha256 digest for production.
- A secret manager or protected secret-entry method. Never commit the worker secret to Git.

## Why one replica

The worker currently uses a SQLite-backed queue and one consumer thread per container. The Deployment therefore uses one replica and a `Recreate` strategy. **Do not add an HPA or manually scale this Deployment above one replica.** Multiple isolated SQLite volumes would create separate queues; sharing a ReadWriteOnce volume between replicas is not a supported scaling design.

Before adding replicas, move queue state and job leases to a shared durable system (for example PostgreSQL with safe row locking or a managed queue), make workers idempotent, coordinate cancellation/recovery and store artifacts in shared object storage.

## Prepare secrets

Create the namespace first:

```bash
kubectl apply -f infra/kubernetes/base/namespace.yaml
```

Create the secret without putting a value in a tracked manifest. Prefer your cloud secret manager / External Secrets integration. For a one-off protected setup, read the value without echoing it:

```bash
read -s -p "Worker shared secret: " VDOAI_WORKER_SHARED_SECRET
echo
kubectl create secret generic vdoai-forensics-worker-secrets \
  --namespace vdoai \
  --from-literal=VDOAI_WORKER_SHARED_SECRET="$VDOAI_WORKER_SHARED_SECRET"
unset VDOAI_WORKER_SHARED_SECRET
```

The value must be high-entropy and at least 32 characters. Store exactly the same value as AppDeploy's encrypted secret `MEDIA_WORKER_SHARED_SECRET`. Configure Kubernetes Secret encryption at rest and restrict RBAC; Kubernetes Secret objects are not a replacement for a cloud secret manager.

## Prepare the image and ingress

1. Publish the worker image from a reviewed, merged release commit. The repository now includes a tag-triggered worker-image release workflow. It only publishes a `worker-vMAJOR.MINOR.PATCH` tag whose commit is already reachable from `main`, after Trivy scan, SBOM generation and signing/attestation.
2. Replace the placeholder image in `base/deployment.yaml` with the published image digest from the release workflow. Prefer `ghcr.io/darshan13302/vdoai-media-forensics@sha256:<digest>`, not a mutable tag.
3. Replace `worker.example.com` in `base/ingress.yaml` with the DNS name assigned to the ingress controller.
4. Create `vdoai-worker-tls` in namespace `vdoai` or configure a reviewed cert-manager issuer.
5. Confirm the ingress controller is in the namespace selected by the NetworkPolicy. Adjust `ingress-nginx` if it differs.
6. Confirm the cluster's DNS pods use labels selected by the NetworkPolicy. Adjust to the actual CoreDNS labels if required.
7. Confirm the storage driver applies `fsGroup: 10001`. If it does not, pre-provision the volume with owner/group 10001. Do not solve this by running FFprobe as root.

## Validate and apply

From the repository root:

```bash
kubectl kustomize infra/kubernetes/base > /tmp/vdoai-worker-rendered.yaml
kubeconform -strict -summary -kubernetes-version 1.32.0 /tmp/vdoai-worker-rendered.yaml
kubectl diff -k infra/kubernetes/base
kubectl apply -k infra/kubernetes/base
kubectl -n vdoai rollout status deployment/vdoai-forensics-worker
kubectl -n vdoai get pods,svc,ingress,pvc
```

Schema validation is not a substitute for cluster admission checks or a server-side dry run. Apply first to a non-production cluster.

The worker Deployment requests 1 GiB RAM / 500m CPU and is capped at 2 GiB / 2 vCPU; the PVC requests 10 GiB. Adjust from measured FFprobe peak memory, job throughput and disk use before production. The existing upload cap remains 1.5 GiB.

## Network exposure and secrets

- The Service is ClusterIP; the Ingress provides the HTTPS endpoint used by AppDeploy.
- Only the configured ingress-controller namespace is allowed to reach TCP/8080.
- Egress allows cluster DNS and external TCP/443 while excluding common private, loopback and link-local IPv4 ranges. The worker's application-level gateway/storage host allowlists still apply.
- This NetworkPolicy does not implement FQDN-aware egress control. Use an egress gateway/proxy or CNI-specific FQDN policy if exact destination enforcement is required.
- The worker's `/v1/*` APIs and `/v1/metrics` require the shared bearer secret. `/healthz` and `/readyz` are readiness/liveness probes.
- Protect the ingress with TLS, platform WAF/rate limits where available and secret rotation procedures.
- NetworkPolicy works only if the chosen CNI enforces it.

After HTTPS DNS and health checks pass, set AppDeploy secrets:
- `MEDIA_WORKER_URL`: HTTPS worker origin.
- `MEDIA_WORKER_SHARED_SECRET`: same secret as the worker environment.
- `MEDIA_WORKER_CALLBACK_BASE_URL`: `https://api-v2.appdeploy.ai/app/vidscope-ai-al7ecb`.

Then deploy the AppDeploy source changes with the hourly retention cron and run the full acceptance checklist in [the Railway worker deployment runbook](../../docs/RAILWAY_WORKER_DEPLOYMENT.md). The runbook's integration steps apply regardless of whether the worker runs on Railway or Kubernetes.

## Operations and rollback

- Watch `/readyz`, queue depth/age, pending bytes, free volume bytes, callback failures and pod restarts.
- Back up persistent queue and callback-recovery report state with the [worker backup and recovery runbook](../../docs/WORKER_BACKUP_RECOVERY.md). Use the image's `maintenance.py` online SQLite backup command; do not copy a live database file or WAL sidecars manually. Keep archives encrypted and off the worker volume.
- Keep one replica and do not remove the PVC during a deployment rollback.
- Roll back the Deployment to the prior image digest, inspect active jobs and callback-recovery reports, then verify the worker's readiness and queue recovery.
- Do not delete the PVC until queued jobs and callback-recovery reports have been reconciled.

This manifest set is a deployment baseline, not proof of a production cluster, independent penetration test, high availability or compliance certification.
