# Automatic updates and releases

BetterChat checks the public GitHub Releases update feed 10 seconds after startup and every six hours afterward. A newer release downloads in the background. The app verifies the publisher signature and the version bound into it before making **Restart and update** available. Downloaded packages are cached and reverified on the next launch. **Updates** in the sidebar provides a manual check, progress, release notes, and retry.

Updates install only after the user explicitly chooses **Restart and update**. Finish or send any drafts first. The Windows installer reopens BetterChat afterward. The application identifier and data directories stay unchanged, retaining the ChatGPT profile, encrypted connection credentials, and Turso configuration. The tunnel helper is part of the update package.

## One-time publisher setup

The signing pair was generated locally by `npm run updates:setup`. Only the public verification key is committed in `src-tauri/tauri.conf.json`. The private key is in the ignored `.updates/signing.key` file. Back it up securely: existing installations trust this key, so generating a replacement would prevent them accepting future updates.

Add the contents of `.updates/signing.key` to the repository Actions secret **TAURI_SIGNING_PRIVATE_KEY** in [GitHub settings](https://github.com/MatthewRandle/betterchat/settings/secrets/actions). The locally generated key has no password; leave **TAURI_SIGNING_PRIVATE_KEY_PASSWORD** unset unless you deliberately use a password-protected key. Never commit the private key or put it in the app.

Alternatively, `npm run updates:github` configures the secret using existing GitHub Git credentials or `GH_TOKEN`. It seals the key to GitHub’s repository encryption key, prints no credentials, and refuses to replace an existing secret. An existing secret must match your publisher key; the release verification step catches a mismatch before publishing.

Local builds automatically use the ignored key file. CI reads only the GitHub secret. A clean clone can run development builds without the private key, but producing a signed installer requires restoring the publisher key or supplying it in the signing environment variable. `updates:setup` refuses to silently replace an established public key.

## Publish a release

The updater-enabled bootstrap version is **0.1.4**. Users running the old 0.1.0 build need to install 0.1.4 once; that build cannot update itself.

After reviewing your changes, run one command from the repository:

```sh
npm run release:patch  # 0.1.4 -> 0.1.5: fixes and small changes
npm run release:minor  # 0.1.4 -> 0.2.0: new features
npm run release:major  # 0.1.4 -> 1.0.0: major changes
```

Choose one command. Each updates all app version files, stages **all unignored working changes**, creates a `Release vX.Y.Z` commit and matching tag, and pushes both to `origin` atomically. The pushed tag starts GitHub Actions; the command finishes before the build and publication complete. The publisher signing secret above must already be configured.

Run from `main`. The command checks version consistency, rejects existing tags, and fetches `origin/main` to ensure your branch is up to date before changing files. It supports Git on PATH and standard Git for Windows installations. It never force-pushes. If the final push fails, it keeps the local release commit/tag and prints the push command to retry after fixing the error; do not rerun the version bump for the same release.

For a specific version or a manually reviewed release commit, the individual steps remain available:

```sh
npm run release:version -- 0.1.5
# Review and commit the version change along with the work being released.
git push origin main
git tag v0.1.5
git push origin v0.1.5
```

The Actions workflow checks version consistency, runs tests, builds/signs the installer, and verifies that its signature matches the public key shipped by the app. It uploads the installer, signature and `latest.json` to a draft, then publishes the completed release. Published versions are never overwritten. Merely editing files or pushing ordinary commits does not publish an update.

## Verify locally

```sh
npm run release:check
npm run build
npm run release:verify-artifact
npm run release:manifest
```

`node scripts/native-update-smoke.mjs` runs the debug app against a local signed feed with ephemeral test keys. It checks verified downloads, deferred installation, cached-package reverification, rejected tampering and version mismatch, network errors, no downgrade, and remote IPC denial. It never launches an installer or uses the publisher private key.

The feed is `https://github.com/MatthewRandle/betterchat/releases/latest/download/latest.json`. Before the first release is published, a manual check will report that the service is unavailable; the app remains usable and retries on the normal schedule. A failed check or download never installs anything. Production accepts HTTPS downloads only and cannot use the debug test endpoint or test publisher override.

This first workflow publishes Windows x64 NSIS installers. Other platforms need their own native build jobs and feed entries. Debug builds do not check automatically. Setting `BETTERCHAT_DISABLE_UPDATE_CHECKS=1` disables scheduled checks for development and isolated tests; manual checks remain available.

Release builds remap the build machine's home/workspace paths and use a filename-only Windows PDB reference, keeping personal build paths out of distributed executables. Only the installer, its public signature, and the update manifest are uploaded; environment files, signing keys, browser profiles, caches, debug symbols, and test results are excluded from Git and release assets.
