# VDO.ai worker image release

## Release policy

The GitHub Actions workflow at `.github/workflows/worker-image-release.yml` builds and publishes the FFprobe worker to GitHub Container Registry (GHCR).

It is intentionally restricted to:
- Manual dispatch from the `main` branch after the implementation has been reviewed and merged.

Pull requests validate the release workflow but never publish an image. The publish job runs only when an authorized maintainer manually dispatches the workflow against `main`.

## Image references

The canonical image name is:

```text
ghcr.io/darshan13302/vdoai-media-worker
```

The release workflow publishes:
- `latest` for a manually approved `main` release.
- `sha-<commit>` for every allowed release build.

The workflow records the immutable OCI digest in the GitHub Actions job summary. Production deployments should pin the image by digest after verifying its provenance, rather than relying on `latest`.

The build uses GitHub's short-lived `GITHUB_TOKEN` with `packages: write`; no long-lived registry token or DockerHub credential is stored in repository secrets. BuildKit provenance and SBOM attestations are enabled.

## Deployment sequence

1. Merge the worker implementation only after both PR validation workflows pass and the mounted-volume/non-root test succeeds.
2. Open Actions → VDO.ai worker image release, select `main`, and manually run the workflow after review.
3. Copy the exact digest from its job summary.
3. Create the Railway worker service from the repository or deploy the published image by digest. Keep the `/data` persistent volume and the configured environment/health settings from [the Railway worker deployment guide](RAILWAY_WORKER_DEPLOYMENT.md).
4. Check `/readyz` over the generated HTTPS domain.
5. Enter the three worker integration secrets into AppDeploy's encrypted secret UI and bind them to the existing app.
6. Deploy the reviewed AppDeploy backend/cron changes and execute the end-to-end acceptance checklist.

Publishing an image does not deploy it to Railway or configure AppDeploy. No image is published while the release workflow is running only on a draft PR branch.
