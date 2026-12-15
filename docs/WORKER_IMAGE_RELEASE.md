# VDO.ai worker image release and supply-chain controls

The worker release workflow is `.github/workflows/worker-image-release.yml`.

## Release trigger and guard

- A release tag must match `worker-vMAJOR.MINOR.PATCH`.
- A manual run is also supported.
- In both cases, the selected commit must already be reachable from `main`. Feature-branch and unmerged PR builds cannot publish a production image.
- The workflow builds only `linux/amd64` for the current single-replica worker profile.
- The image is published to `ghcr.io/darshan13302/vdoai-media-forensics` only after a HIGH/CRITICAL vulnerability and secret scan passes.

## Supply-chain outputs

For each successful release, the workflow:
1. Builds the separate FastAPI/FFprobe worker from its Dockerfile.
2. Scans the local image with Trivy v0.77.0 before publishing.
3. Generates a CycloneDX SBOM from the scanned image.
4. Publishes a semantic release tag and source-commit tag to GHCR.
5. Resolves and records the immutable image digest.
6. Creates a keyless Cosign signature using the GitHub Actions OIDC identity.
7. Publishes a GitHub SLSA build-provenance attestation and an SBOM attestation.
8. Uploads the SBOM as a workflow artifact.

The workflow needs no long-lived registry password; it uses the repository-scoped `GITHUB_TOKEN` and GitHub OIDC. The repository is public, so GitHub artifact attestations are supported on standard GitHub plans. Package visibility and retention should still be reviewed in GitHub's package settings.

## Release command and verification

After PR #1 is reviewed and merged, create a release tag from `main`:

```bash
git checkout main
git pull --ff-only
git tag worker-v1.0.0
git push origin worker-v1.0.0
```

Do not tag the current unmerged feature branch. The workflow rejects commits that are not ancestors of `main`.

Verify the image's signature and attestations before deployment:

```bash
cosign verify ghcr.io/darshan13302/vdoai-media-forensics@sha256:<digest> \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp 'https://github.com/DARSHAN13302/VDO.ai/.github/workflows/worker-image-release.yml@refs/tags/worker-v.*'

gh attestation verify oci://ghcr.io/darshan13302/vdoai-media-forensics@sha256:<digest> \
  --repo DARSHAN13302/VDO.ai
```

Use the immutable `@sha256:` reference in Railway/Kubernetes. Update the Kubernetes Deployment's placeholder image only after a successful release. The workflow does not deploy AppDeploy, provision a cloud service, or add worker secrets.

## Important limits

- This workflow publishes only after a mainline release. It has not published an image simply by existing in the repository.
- Trivy is configured to fail on HIGH and CRITICAL image vulnerabilities or secret findings; findings must be fixed or narrowly reviewed before the tag is re-issued.
- The SBOM represents the built container image. Keep it with the release and use the attestation to connect it to the image digest.
- The workflow is not a multi-architecture build, multi-region deployment, runtime protection system or independent penetration test.
- The worker still uses SQLite and must remain single-replica until the queue is migrated to a shared durable system.
