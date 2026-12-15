# VDO.ai DevSecOps security gates

This repository includes a PR-triggered security workflow at `.github/workflows/devsecops-security-gates.yml`.

## Automated checks

| Gate | Tool | Scope |
|---|---|---|
| Secret scanning | Gitleaks 8.30.1 | Full Git history, with redacted output |
| JavaScript SCA | `npm audit` | Locked direct and transitive npm dependencies; fail on high/critical advisories |
| Python SCA | `pip-audit` 2.10.1 | Worker requirements against the Python advisory database |
| SAST | GitHub CodeQL Action v4 | JavaScript/TypeScript and Python source |

The workflow uses read-only repository access for ordinary jobs. CodeQL receives only the additional `security-events: write` permission required to publish analysis results. Do not add production secrets to PR workflows.

## Release and remediation policy

1. Review every secret-scanning finding. If a real credential was ever committed, revoke/rotate it immediately; deleting the line is not enough because Git history may still contain it.
2. Resolve or formally review high/critical dependency advisories. Do not blindly auto-upgrade security-sensitive runtime dependencies without tests.
3. Triage CodeQL alerts, fix exploitable paths, and document accepted false positives with narrow, reviewed suppressions.
4. Re-run the relevant tests and security workflows after remediation.
5. Before publishing a worker image, add a container vulnerability scan, generate an SBOM, sign the image and deploy by immutable digest. Those release/artifact controls are a separate gate; this workflow does not publish or deploy an image.
6. Security workflow success is not a penetration test, compliance certification or proof that the running AppDeploy service is secure.

## Current limits

- `npm audit` and `pip-audit` report vulnerabilities known to their upstream advisory sources at scan time; they cannot prove a dependency is free of unknown defects.
- Gitleaks scans the Git history available to the checkout and redacts findings in output. A detected real secret must be revoked even if a baseline/suppression is later used.
- CodeQL covers source patterns and supported languages; it does not replace runtime tests, authorization testing, fuzzing, infrastructure review or independent penetration testing.
- The worker still needs a production container scan, SBOM/signature workflow, secrets-manager integration, TLS/domain, private network policy and live acceptance test before deployment.
