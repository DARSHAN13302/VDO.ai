# JavaScript dependency management

## Reproducible install contract

- `package.json` expresses the accepted direct dependency ranges.
- `package-lock.json` records the reviewed full dependency graph, exact versions, registry locations and integrity hashes.
- Local clean installs and normal build CI use `npm ci`. This removes any pre-existing `node_modules` tree and installs from the committed lockfile; it must not silently update the lockfile.
- The JavaScript security job also uses `npm ci`, with lifecycle scripts disabled, before running `npm audit --audit-level=high`.
- CI must not run `npm install`, `npm update`, or `npm install --package-lock-only` as part of normal validation. Dependency changes are reviewed source changes, not an automatic CI side effect.

## Updating dependencies

1. Start from a clean branch and a clean working tree.
2. Change the intended direct dependency in `package.json` using npm.
3. Review both `package.json` and `package-lock.json` diffs. Check for unexpected major upgrades, new packages, platform-specific optional packages and registry URL changes.
4. Run `npm ci`, `npm audit --audit-level=high`, `npm run build`, TypeScript checks and the project tests.
5. Commit `package.json` and `package-lock.json` together. Never hand-edit integrity hashes or resolved tarball URLs.

## CI runtime

The frontend workflow and JavaScript audit use Node.js 22.16.0. The lockfile uses npm's lockfile format version 3. The application also depends on AppDeploy's build-time `@appdeploy/client` injection; the frontend validation workflow creates a temporary CI-only type/runtime shim for that platform SDK. The shim is not committed and must not be copied into production builds.

## Security notes

- `npm audit` is an advisory-database check, not proof that packages are safe or that the application is secure.
- The audit fails for high or critical advisories. A reported issue requires dependency impact analysis and a deliberate upgrade or documented mitigation.
- Lifecycle scripts are disabled in the dedicated audit job to reduce package-install execution during security scanning. The normal build install can run package lifecycle scripts when required by packages.
- Do not commit `.npmrc` credentials, registry tokens, private package credentials, or access keys.
- Lockfile changes should be made by npm and reviewed in code review. Do not refresh the lockfile just to make a CI run green.
