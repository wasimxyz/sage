# Workflows

`ci.yml` runs on pushes and pull requests to `main`. `release.yml` runs on `v*` tags and publishes the app. Read `docs/release.md` and `docs/signing.md` before you change either one.

## Rules

- Both workflows install tools the same way: Zig 0.16.0, Node 24, the Native SDK CLI from `.native-sdk-version` with `npm install -g --ignore-scripts`, and each package's dependencies. Change both together.
- In `ci.yml`, each job installs only what it needs. The `checks` job runs on Linux with no Zig. The `macos` job installs no npm dependencies.
- CI calls make targets (`make check`, `make test-js`, `make test-zig`, `make fe-build`). The release build job calls `make test`. Put new logic in the `Makefile`, not in a workflow step.
- The `macos` job and the release build job need the `macos-26` runner for the macOS 26 SDK, which the speech library needs. The Zig tests need macOS for the Keychain and the system frameworks. The `checks` job needs no macOS.
- GitHub is short on Macs and cancels a job that waits about 15 minutes for one. So `ci.yml` has one macOS job. Put a new check that needs a Mac in it, not in a second job.
- Pin each third-party action to a full commit SHA, with its version in a comment. The release sign job holds the signing key, and `security-tests/signing.test.ts` fails on a tag.
- A runner gets every secret its job uses when the job starts. So in `release.yml`, a signing secret goes only to a job that installs no npm package, and inside it only to the step that needs it.
- `release.yml` builds, signs, and publishes in separate jobs. The build job runs npm install scripts, so it gets no secret and a read-only token. The sign job installs nothing, unpacks the app with `scripts/unpack-app.sh`, imports the certificate, and deletes it right after `make release-archive`.
- In `release.yml`, a job that gets a signing secret uses only `actions/checkout`, `actions/download-artifact`, and `actions/upload-artifact`, runs no `make` target but `release-archive`, and has no `continue-on-error`. `security-tests/signing.test.ts` also fails when a script that job runs calls a package manager or the Native SDK CLI.
- Only the `macos` job caches Zig's build output. Its key names the Zig version, so a Zig bump changes the key too. `release.yml` never uses a cache.
- A workflow change is proven only when it runs on GitHub. Try a `release.yml` change with an rc tag first. An rc tag doesn't change the version in `app.json`.
- A failed rc tag stays, and the next try gets a new number, such as `rc.2`. A failed final tag is deleted and pushed again on the fixed merge commit, as `docs/release.md` shows.
- A flaky test on `main` gets fixed. A rerun isn't a fix.
- GitHub's API sometimes answers 503, and `gh pr checks --watch` can die on a timeout. Wrap `gh` calls that wait in a retry loop.

## Skills

- `github-actions-hardening`, pinned at https://github.com/github/awesome-copilot/tree/93fc8b9ee3ef56b9b5e7261e6ce92d314cb2c1cf/skills/github-actions-hardening: triggers, token permissions, and pinning actions.
