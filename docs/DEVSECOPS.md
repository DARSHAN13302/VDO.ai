# VDO.ai DevSecOps security gates

This repository includes a PR-triggered security workflow at `.github/workflows/devsecops-security-gates.yml`.

## Automated checks

| Gate | Tool | Scope |
|---|---|---|
| Secret scanning | Gitleaks 8.30.1 | Full Git history, with redacted output |
| JavaScript SCA | `npm audit` | Direct/transitive dependencies resolved from the current package.json ranges for the audit run; fail on high/critical advisories |
| Python SCA | `pip-audit` 2.10.1 | Worker requirements against the Python advisory database |
| SAST | GitHub CodeQL Action v4 | JavaScript/TypeScript and Python source |
| Workflow lint | actionlint 1.7.12 | All GitHub Actions YAML, expressions and embedded shell checks |

The workflow uses read-only repository access for ordinary jobs. CodeQL receives only the additional `security-events: write` permission required to publish analysis results. Do not add production secrets to PR workflows.

## Release and remediation policy

1. Review every secret-scanning finding. If a real credential was ever committed, revoke/rotate it immediately; deleting the line is not enough because Git history may still contain it.
2. Resolve or formally review high/critical dependency advisories. Do not blindly auto-upgrade security-sensitive runtime dependencies without tests.
3. Triage CodeQL alerts, fix exploitable paths, and document accepted false positives with narrow, reviewed suppressions.

The repository currently has no committed npm lockfile. The JavaScript audit job therefore generates a temporary lockfile for that run, installs with lifecycle scripts disabled and audits the resolved dependency tree. This gives a current advisory check but is not a reproducible build graph. Add and review a committed `package-lock.json` before treating npm installation as release-reproducible.

The root `.gitleaksignore` contains two exact, commit-specific fingerprints for retired test-only placeholder bearer tokens that were never provider credentials. The literals have been removed from the current workflow/test sources and now derive test values at runtime. These two historical fingerprints are narrowly ignored; the generic API-key rules remain enabled across all other history and future commits. If an actual credential is ever identified, revoke/rotate it rather than adding a broad ignore.
4. Re-run the relevant tests and security workflows after remediation.
5. The separate `.github/workflows/worker-image-release.yml` now builds the worker only from a reviewed commit reachable from `main`, scans the local image with Trivy v0.77.0 before publication, generates a CycloneDX SBOM, publishes versioned and source-SHA tags to GHCR, signs the immutable digest with keyless Cosign, and publishes GitHub build-provenance and SBOM attestations. The release workflow does not deploy the image or AppDeploy.
6. Security workflow success is not a penetration test, compliance certification or proof that the running AppDeploy service is secure.

## Current limits

- `npm audit` and `pip-audit` report vulnerabilities known to their upstream advisory sources at scan time; they cannot prove a dependency is free of unknown defects. Until a committed `package-lock.json` exists, npm's resolved transitive graph can change between runs.
- Gitleaks scans the Git history available to the checkout and redacts findings in output. A detected real secret must be revoked even if a baseline/suppression is later used.
- CodeQL covers source patterns and supported languages; it does not replace runtime tests, authorization testing, fuzzing, infrastructure review or independent penetration testing.
- The worker release pipeline exists but has not yet published a release image. The runtime still needs secrets-manager integration, TLS/domain, enforced private network policy, persistent storage and live acceptance testing before deployment.
