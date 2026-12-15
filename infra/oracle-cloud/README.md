# VDO.ai worker on Oracle Cloud Always Free

This deployment target runs only the separate ARM64 FFprobe metadata worker. It does not replace or redeploy the existing AppDeploy application.

## Cost and reliability contract

The intended VM is an OCI Ampere A1 Flex instance configured at **2 OCPUs and 12 GB RAM**, with the default **50 GB boot volume**. Oracle lists the A1 allocation as Always Free and includes 200 GB total boot/block volume capacity in the home region.

- [OCI Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
- [OCI Free Tier](https://www.oracle.com/cloud/free/)
- [GitHub ARM64 hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- [GitHub Packages billing](https://docs.github.com/en/billing/concepts/product-billing/github-packages)

**Important limitations:**

- OCI signup requires payment-card verification. Oracle says it may place a small temporary authorization hold and will not charge the card unless the account is upgraded. Do not upgrade to Pay As You Go for this plan.
- Always Free A1 instances can be reclaimed if CPU, network and (for A1) memory utilisation remain below Oracle's published thresholds for seven days. This is not an uptime guarantee or production SLA.
- A1 capacity can be unavailable in some home regions. Do not upgrade or choose a paid shape when capacity is unavailable.
- The free compute allocation is not a multi-zone/redundant setup. Keep encrypted off-host backups and accept that free hosting may be interrupted.
- The worker's 1.5 GiB per-file limit remains unchanged. The deployment is a single process and a single replica, not a horizontally scalable fleet.
- A free VM is not automatically a secure deployment. Follow the network, SSH, firewall, patching and secret steps below.

If you cannot accept a temporary card authorization, possible instance reclamation, or occasional outage, do not use this as a production host. The common no-card alternatives reviewed (such as Render Free) do not offer both a persistent disk and free background workers for this workload.

## 1. Create the OCI VM

1. Create one Oracle Cloud Free Tier account at [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/). Select the closest available Indian home region (Hyderabad or Mumbai, if offered and capacity is available). The home region is difficult to change later.
2. Use **Compute → Instances → Create instance**.
3. Select an Ubuntu 24.04 LTS **ARM64** image marked **Always Free Eligible**.
4. Select **VM.Standard.A1.Flex**, **2 OCPUs**, **12 GB memory**. Do not add additional compute shapes or trial-only resources.
5. Keep the default **50 GB boot volume**. It is included in the 200 GB total Always Free block-volume allowance in the tenancy's home region.
6. Create or select a VCN with an Internet Gateway and a public subnet. Assign the VM a public IPv4 address. Do not create a paid NAT Gateway or load balancer.
7. Upload your own SSH public key. Store the private key securely on your own computer; never upload it to GitHub or paste it into chat.
8. Create a Network Security Group (NSG) and attach it to the VM. Add only:
   - TCP 22 from your current trusted public IP /32.
   - TCP 80 from 0.0.0.0/0 for the HTTP-01 certificate challenge and HTTP-to-HTTPS redirect.
   - TCP 443 from 0.0.0.0/0 for the worker's HTTPS API.
   - No inbound rule for TCP 8080, 8000, 5432, or SSH from all addresses.
9. Confirm the instance's console label says **Always Free Eligible** and the shape/boot disk values match the limits above before creating it. Do not select a paid shape, paid storage, a load balancer, or an upgraded account.

If OCI reports Out of host capacity, do not upgrade or select a paid shape; try again later or select another available Always Free home region before creating the tenancy.

## 2. Publish a scanned ARM64 container image

This repository includes .github/workflows/oracle-worker-image-release.yml. After the deployment-preparation PR is merged, changes to the worker or release workflow on main automatically start a build on GitHub's public ARM64 runner. The workflow also supports manually versioned oracle-worker-vMAJOR.MINOR.PATCH tags. It only publishes source commits already reachable from main. Before publication it:

- Builds for linux/arm64. The runtime uses an upstream FFprobe 9.1 binary compiled from the official source tarball after validating its PGP signature against the pinned release-key fingerprint; network protocols and decoding/encoding/filter/mux components are disabled.
- Scans the local image for HIGH and CRITICAL vulnerabilities and secrets using Trivy.
- Generates a CycloneDX SBOM.
- Publishes to GHCR, signs the immutable digest with Cosign keyless signing, and attaches GitHub provenance/SBOM attestations.

After the deployment-preparation PR is reviewed and merged, wait for the automatic main-branch [Oracle worker release workflow](../../.github/workflows/oracle-worker-image-release.yml) to pass. Copy the full image digest from the workflow summary (ghcr.io/darshan13302/vdoai-media-forensics@sha256:...). For later explicit versioned releases, create a tag on a reviewed main commit:

~~~bash
git checkout main
git pull --ff-only
git tag oracle-worker-v0.1.0
git push origin oracle-worker-v0.1.0
~~~

The first GHCR package may be private by default. In GitHub package settings, make the worker package **public** so the VM can pull it anonymously. Public container images are currently free on GHCR. Do not create a personal access token on the VM just to pull this public image.

### Current verified ARM64 release (2026-12-15)

The following immutable image was built from reviewed main commit `3dbb2aab2314dbf474007241b75c8bbf904ec77b`, passed the Trivy HIGH/CRITICAL vulnerability and secret scan, was published to GHCR, signed with Cosign keyless signing, and received GitHub build-provenance and CycloneDX SBOM attestations:

```text
ghcr.io/darshan13302/vdoai-media-forensics@sha256:0cdd60369e059bfbd9af8cf1e9fa0d8aed9b5b8698d29340f0d85565707a2eac
```

Use this digest as the installer input for the current release. Re-check this file and the workflow summary for future releases; do not assume this digest remains the newest release.

## 3. Prepare the VM

Connect using the SSH key you generated:

~~~bash
ssh -i /path/to/private-key ubuntu@<VM_PUBLIC_IP>
~~~

Install Git and clone the public repository:

~~~bash
sudo apt-get update
sudo apt-get install -y git
git clone --depth 1 --branch main https://github.com/DARSHAN13302/VDO.ai.git
cd VDO.ai
~~~

Run the installer as root:

~~~bash
sudo ./scripts/oracle/install-worker.sh
~~~

It prompts for:

- A worker DNS hostname, recommended as <VM_PUBLIC_IP>.sslip.io (this free dynamic DNS name resolves to the IP; no domain purchase is needed).
- Your trusted SSH source CIDR, for example 203.0.113.42/32. Use the same CIDR in the OCI NSG.
- The exact ARM64 GHCR image digest from the release summary.
- A high-entropy hexadecimal secret. Before connecting to the VM, generate one on your own computer with `openssl rand -hex 32` (or `python -c "import secrets; print(secrets.token_hex(32))"`). Enter the same 64-character value that will later be stored as MEDIA_WORKER_SHARED_SECRET in AppDeploy. The installer masks the input, never prints it, accepts only 64-128 hexadecimal characters and stores it in /opt/vdoai-worker/.env with mode 0600. Never paste the secret into chat or commit it.

The installer:

- Installs Docker from Docker's official Ubuntu repository and Caddy from its stable package repository.
- Disables SSH password and root login, enables unattended security updates and Fail2ban.
- Enables UFW with default-deny inbound policy, SSH limited to the supplied CIDR, and only HTTP/HTTPS public access.
- Binds the worker API to 127.0.0.1:8080; Caddy terminates TLS and proxies to loopback.
- Runs one container with a read-only root filesystem, no-new-privileges, dropped Linux capabilities except the entrypoint's required volume setup capabilities, PID/memory/CPU limits, log rotation, and a persistent /data bind mount.
- Caps queued work at five jobs / 3 GiB for the small single-VM profile.

Do not add a public inbound firewall rule for port 8080. Do not store the shared secret in the repository, shell history, GitHub Actions variables, or plain chat.

## 4. Verify the worker before connecting AppDeploy

After the DNS name resolves and Caddy obtains its TLS certificate:

~~~bash
curl -fsS https://<VM_PUBLIC_IP>.sslip.io/healthz
curl -fsS https://<VM_PUBLIC_IP>.sslip.io/readyz
~~~

The readiness response must show authentication, FFprobe, worker thread, SQLite database and storage checks as ready. Also inspect the container:

~~~bash
sudo docker compose --env-file /opt/vdoai-worker/.env \
  -f /opt/vdoai-worker/worker.compose.yaml ps
sudo docker logs --tail 100 vdoai-media-forensics
~~~

The /readyz endpoint is a readiness probe, not a substitute for the authenticated /v1 API. Keep the host and worker updated; periodically review OS updates, Caddy certificates, container scan results and disk use.

## 5. Connect the live AppDeploy backend

The AppDeploy app currently has only GEMINI_API_KEY; the worker integration variables are not configured yet. After the HTTPS worker passes readiness, use AppDeploy's secure secret-entry form to add these three backend secrets:

- MEDIA_WORKER_URL = https://<VM_PUBLIC_IP>.sslip.io
- MEDIA_WORKER_SHARED_SECRET = the exact secret entered into the VM installer
- MEDIA_WORKER_CALLBACK_BASE_URL = https://api-v2.appdeploy.ai/app/vidscope-ai-al7ecb

Then deploy the merged AppDeploy source changes from PR #1 to the existing app (do not create a second AppDeploy app). Confirm the backend deploy is ready and QA passes before testing. The hosted AppDeploy snapshot is not automatically updated by merging code to GitHub.

Only upload new test media after all three secrets are saved and the AppDeploy source is redeployed. Media uploaded before worker staging is enabled is not retroactively staged. Run the complete acceptance flow: fresh upload, source staging, scan, callback, private report retrieval, cancel while running, deletion, and cross-account ownership denial. Do not upload sensitive or third-party media without proper authorization.

## 6. Backup and recovery

The worker image includes /app/maintenance.py with backup, verify and restore. Backups include the SQLite queue and callback-recovery JSON reports; they exclude in-progress media scratch files. They are not encrypted by the worker CLI. Encrypt every archive before sending it off the VM (for example with age or another established public-key encryption tool), store it in an access-controlled off-host location, and periodically perform a restore drill into a new directory. Do not treat a backup stored only on the same boot disk as disaster recovery.

No backup scheduler, off-host destination, restore drill or cloud alerting is provisioned by this runbook. Do not claim those controls are active until configured and tested.

## Rollback

Keep the previous signed image digest before upgrading. To roll back, update only VDOAI_WORKER_IMAGE in /opt/vdoai-worker/.env to the prior digest, then run:

~~~bash
sudo docker compose --env-file /opt/vdoai-worker/.env \
  -f /opt/vdoai-worker/worker.compose.yaml pull
sudo docker compose --env-file /opt/vdoai-worker/.env \
  -f /opt/vdoai-worker/worker.compose.yaml up -d
~~~

Do not delete /opt/vdoai-worker/data during rollback; it contains the durable SQLite queue and recovery reports.

## Free-tier guardrails and cleanup

- Stay within the Always Free A1 allowance (2 OCPU / 12 GB total) and 200 GB combined boot/block storage in the home region.
- Do not upgrade the tenancy to Pay As You Go. Do not create paid compute, reserved paid storage outside the free allowance, paid NAT, paid load balancers, managed Kubernetes, or paid database services for this deployment.
- OCI Always Free instance reclamation and capacity availability are provider-controlled; the free offer does not promise uptime.
- Monitor OCI usage and confirm every new resource is marked Always Free eligible before creation.
- To stop hosting, stop and delete the worker VM and any attached volume that is no longer needed, then verify the OCI console shows no billable resources remaining. Deleting a VM without separately deleting a retained boot volume may leave storage allocated.
