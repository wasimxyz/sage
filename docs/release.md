# Releasing Sage

This page explains how to publish a Sage release and how installed copies find it. You push a version tag, and GitHub Actions packages, signs, notarizes, and publishes the app. The release carries a disk image for new installs and a signed update feed for copies that are already installed.

## What a release contains

A release has four files, all built from the same commit. The version in a file name is the `version` in `app.json`.

- `Sage-0.1.0-macos.dmg`: the disk image for new installs
- `Sage.dmg`: the same disk image with no version in its name, so a link to `releases/latest/download/Sage.dmg` always gets the newest full release
- `Sage-0.1.0-macos-update.zip`: the app bundle that installed copies download
- `native-update.json`: the update feed, signed with the update key

Builds are for Apple silicon only. Release builds are signed with a Developer ID and notarized by Apple, as [Signing and notarization](#signing-and-notarization) explains. They leave Memories off, because `SAGE_MEMORY` keeps its default of `false`.

The app carries `Contents/Frameworks/libSageSpeech.dylib`, the speech engine for [dictation](dictation.md#the-speech-library). It is built with the macOS 26 SDK, so the release workflow runs on `macos-26`.

The app itself opens on macOS 11 and later, and dictation needs macOS 26. The bundled Ollama is built for macOS 14 and later, and Node.js for macOS 13.5 and later. So on an older Mac, expect the journal to work without local AI or Chat.

## The update key

The feed is signed with an Ed25519 key. The public half is in `app.json` under `updates.public_key`, and an installed Sage trusts only that key. The private half is in the `UPDATE_PRIVATE_KEY` repository secret, as base64.

Keep a backup of the private key outside the repository. If you lose it, installed copies can never verify another update, and people have to download a new build by hand. Sage cannot move a copy to a new key.

To replace the key, generate a new one, store it in the secret, and put the public key it prints in `app.json`:

```sh
native update keygen --private-key ~/.keys/sage-update.key
```

```sh
base64 -i ~/.keys/sage-update.key | gh secret set UPDATE_PRIVATE_KEY
```

Copies built with the old key do not update to builds signed with the new one.

## Signing and notarization

macOS opens a downloaded app without a warning only when Apple has notarized it. Releases up to 0.6.4 were signed ad hoc, so macOS blocked them with **“Sage” Not Opened** and offered only **Move to Trash** and **Done**.

The release workflow signs Sage with a Developer ID Application certificate. Then it sends the app and the DMG to Apple’s notary service and staples each ticket to it, so Gatekeeper can check Sage even without a network connection. [Scripts](../scripts/README.md#signing-and-notarizing) explains what each script signs.

### The secrets

Five repository secrets hold what the workflow needs. It checks that all five are set before it builds anything.

- `MACOS_CERTIFICATE_P12`: the Developer ID Application certificate and its private key, exported as a `.p12`, as base64
- `MACOS_CERTIFICATE_PASSWORD`: the password you gave the `.p12`
- `NOTARY_API_KEY`: an App Store Connect API key’s `.p8` file, as base64. It must be a Team key, because Individual keys can’t use notarytool.
- `NOTARY_API_KEY_ID`: that key’s Key ID
- `NOTARY_API_ISSUER_ID`: the Issuer ID shown above the Team keys

To make them:

1. In Xcode, open Settings > Accounts, select the team, and choose **Manage Certificates**.
2. Click + and choose **Developer ID Application**, which only the Account Holder can make.
3. In Keychain Access, find the certificate under My Certificates and export it as a `.p12` with a password.
4. In App Store Connect, open Users and Access > Integrations > App Store Connect API, then Team Keys, and generate a key with **Developer** access, which is enough for notarytool.
5. Download its `.p8`, which Apple lets you download only once.
6. Store the secrets:

```sh
base64 -i DeveloperID.p12 | gh secret set MACOS_CERTIFICATE_P12
```

```sh
gh secret set MACOS_CERTIFICATE_PASSWORD
```

```sh
base64 -i AuthKey_XXXXXXXXXX.p8 | gh secret set NOTARY_API_KEY
```

```sh
gh secret set NOTARY_API_KEY_ID
```

```sh
gh secret set NOTARY_API_ISSUER_ID
```

Keep a backup of the `.p12` and the `.p8` outside the repository, like the update key, and keep both private. Apple says an app signed with a revoked Developer ID certificate can no longer be installed or opened. When the certificate expires, copies already signed with it keep working, and the next release needs a new certificate from the same team.

### The team can’t change

A signed copy of Sage accepts an update only when the same team signed it. So every release must come from the same Apple Developer team, or installed copies can never update again. Copies from before the first signed release have no team to check, so they accept the first signed update.

### The provisioning profiles

Touch ID can keep its copy of the journal key in the data protection keychain. It does that only when the app carries a provisioning profile that allows Sage’s Keychain entitlements, as [The Touch ID Keychain mirror](security/keychain.md#the-data-protection-keychain) explains.

`scripts/profiles/` holds one Developer ID profile for each bundle id: `com.wasimxyz.sage.provisionprofile` and `com.wasimxyz.sage-local.provisionprofile`. They aren’t secret, because every release carries one at `Contents/embedded.provisionprofile`.

macOS checks the profile when Sage is installed and at every launch:

- **An expired profile** stops Sage from opening, and the updater can’t fix that. Apple makes Developer ID profiles last 18 years, and the current ones expire on 2044-11-26.
- **A new certificate** needs new profiles, because each profile lists the certificates that may sign the app. Commit them before the first release signed with that certificate. Until then, `sign-app.sh` stops before it signs anything.
- **A release without the profile** can’t read a journal key that Touch ID has already moved. So `check-signed-app.sh` stops a release that doesn’t carry the checkout’s profile.

To make the profiles:

1. In Certificates, Identifiers & Profiles, add an explicit App ID for each bundle id, with no capabilities.
2. Under Profiles, click +, choose **Developer ID**, then the profile type **Mac** and the App ID.
3. Choose the Developer ID Application certificate in `MACOS_CERTIFICATE_P12`, then name, generate, and download the profile.
4. Save each one as `scripts/profiles/<bundle id>.provisionprofile`.
5. Run `sh scripts/check-profile.sh scripts/profiles/com.wasimxyz.sage.provisionprofile com.wasimxyz.sage`, and the same for Sage Local.

The portal shows the certificate’s end date as “Available for Download Until”. The profile’s own expiry is in the file, and `check-profile.sh` prints it. It also checks Apple’s signature, so a profile that changed after the download fails.

### Sign a build on your Mac

`make package-archive` and `make package-local` sign ad hoc unless `SAGE_SIGN_IDENTITY` names a Developer ID Application identity in your keychain. A Developer ID build from Sage’s team also carries its bundle id’s profile from `scripts/profiles/`, so a signed Sage Local reaches the data protection keychain too. A build another team signs leaves the profile out, so Touch ID uses the login keychain.

To try a signed and notarized build, store a notarytool profile once, then build Sage Local and notarize it:

```sh
xcrun notarytool store-credentials sage-notary --key AuthKey_XXXXXXXXXX.p8 --key-id KEYID --issuer ISSUERID
```

```sh
SAGE_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" make package-local
```

```sh
SAGE_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" SAGE_NOTARY_PROFILE=sage-notary sh scripts/notarize.sh "zig-out/local/Sage Local.app"
```

## Bump the bundled Ollama

The packaged app carries a pinned Ollama. `scripts/fetch-ollama.sh` holds its version and the SHA-256 values for the download and its LICENSE. To move to a new version:

1. Open the [Ollama releases page](https://github.com/ollama/ollama/releases) and find the new release. Take the SHA-256 of `ollama-darwin.tgz` from that release’s `sha256sum.txt`, and the SHA-256 of `LICENSE` at its tag.
2. Change `OLLAMA_VERSION`, `expected_sha`, and `license_sha` in `scripts/fetch-ollama.sh`.
3. Change the version in [Scripts](../scripts/README.md#packaging), and the version and sizes under [How installed copies update](#how-installed-copies-update).
4. Quit Sage Local, then run `make smoke-local`. It builds Sage Local and checks that the app’s own Ollama starts and answers with the version `scripts/fetch-ollama.sh` pins.
5. If the build stops with “is a program Sage does not know how to sign”, add that program to `scripts/sign-app.sh` and run `make smoke-local` again.
6. Check that `lipo -archs "zig-out/local/Sage Local.app/Contents/Resources/ollama/ollama"` still says `arm64`.
7. Send the change as a small PR of its own.

## Cut a release

A release starts with a version bump and ends with a tag on `main`.

1. Set the new version in every file listed below. It must be three numbers, such as `0.1.1`, because the updater rejects anything else.
2. Run `make check`. It runs `scripts/release-version.sh`, which lists every file that disagrees with `app.json`.
3. Merge the change to `main`.
4. Wait for CI to pass on the merge commit.
5. Tag the merge commit and push the tag:

```sh
git tag v0.1.1
git push origin v0.1.1
```

The version is in these files:

- `app.json` and `build.zig.zon`
- `frontend/package.json`, `agent/package.json`, `agent/packages/world-encrypted-local/package.json`, and `eval-dashboard/package.json`
- `package-lock.json` in `frontend/`, `agent/`, and `eval-dashboard/`, in Sage’s own entries

In each `package-lock.json`, change only Sage’s own `version` fields. Other packages in the same file can share the number, so a search and replace would change them too.

To rehearse a release, push a tag such as `v0.1.1-rc.1`. An `rc` tag builds the version in `app.json` and publishes a GitHub prerelease. The feed URL and the `Sage.dmg` link point at the latest full release, so installed copies and new downloads never see a prerelease.

## What the workflow does

`.github/workflows/release.yml` runs on every pushed tag that starts with `v`. It runs four jobs, one after another, each on a fresh runner.

The `check-secrets` job:

1. Checks that the five [signing secrets](#the-secrets) are set.

The `build` job:

2. Checks that the runner has the macOS 26 SDK, which the speech library needs.
3. Checks that the tag is on `main` and that its version matches `app.json`.
4. Installs Zig, Node.js, the pinned Native SDK CLI, and the dependencies.
5. Runs `native validate app.json`, `make check`, and `make test`.
6. Runs `make package`, which builds the `.app` with Chat, Node.js, Ollama, and the speech library inside.
7. Packs the app in a tar, which keeps its symlinks and file modes, and uploads it.

The `sign` job:

8. Downloads the tar and unpacks it with `scripts/unpack-app.sh`, which stops if the tar holds anything but `Sage.app` or a link in the app points outside it.
9. Puts the certificate in a temporary keychain with `scripts/import-signing-certificate.sh`.
10. Runs `make release-archive`, which signs and notarizes the app and the DMG, and builds the update ZIP from the notarized app. Then it checks that the app and the DMG pass Gatekeeper, that the app in the ZIP carries its ticket, and that both apps carry the [provisioning profile](#the-provisioning-profiles).
11. Deletes the temporary keychain and the `.p8`, even when an earlier step failed.
12. Uploads the DMG and the update ZIP.

The `publish` job:

13. Installs Node.js and the pinned Native SDK CLI.
14. Signs the ZIP into `native-update.json`. The signer also checks that the ZIP holds an arm64 app with the right bundle ID and version.
15. Copies the DMG to `Sage.dmg`, creates a draft release with the four files, then publishes it. Publishing last means “latest” never points at a release that is missing its ZIP or `Sage.dmg`.

Only the `check-secrets` job and the sign job get the signing secrets, and neither installs an npm package. A runner gets every secret its job uses when the job starts, and a process on it can read them from the runner’s memory. So the build job, which runs npm install scripts, gets no secret and a token that can only read.

The build job still makes the app that the sign job signs, so npm code there could change the app. `codesign` writes through links, so step 8 stops on a link that could make it change files on the sign job’s runner. The publish job installs the Native SDK CLI, an npm package, and gets only the update key and a token that can write to the repository.

GitHub writes the release notes. The feed’s own notes are empty, so the update dialog says only that the version is ready to install.

## If the workflow fails

A failure before step 15 publishes nothing. If Apple rejects a submission in step 10, the notary log printed above the error says why.

Fix the cause, and merge the fix to `main` when it changes a file. What comes next depends on the tag:

- **A failed `rc` tag** stays. Tag the fix with the next number, such as `v0.1.1-rc.2`.
- **A failed final tag** is deleted and pushed again on the fixed merge commit:

```sh
git tag -d v0.1.1
git push origin :refs/tags/v0.1.1
git tag v0.1.1
git push origin v0.1.1
```

A failure during step 15 can leave a draft release. Delete the draft on GitHub first, since creating a release fails when one already exists for the tag.

## If GitHub has no free Mac

The `build`, `sign`, and `publish` jobs each need a Mac, and GitHub cancels a job that waits about 15 minutes for one. You can run the same steps on your own Mac instead. It needs Apple silicon, Xcode 26 for the macOS 26 SDK, the update key, the Developer ID certificate in your keychain, and a [notary profile](#sign-a-build-on-your-mac).

1. Bump the version, merge it, and wait for CI, as [Cut a release](#cut-a-release) explains. Don’t push the tag yet.
2. Check out the merge commit in a new worktree inside your checkout. Never build a release under `/private/tmp`: eve writes the build folder’s path into Chat’s bundle, and any program can make a folder there.
3. Use Node.js 24 and the pinned Native SDK CLI, as the workflow does, and install the dependencies with `npm ci` in `frontend/`, `agent/`, and `eval-dashboard/`.
4. Check the version, then run the checks and tests:

```sh
sh scripts/release-version.sh v0.1.1
native validate app.json
make check
make test
```

5. Build the app, then sign, notarize, and archive it:

```sh
make package
SAGE_SIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)" SAGE_NOTARY_PROFILE=sage-notary make release-archive
```

6. Sign the update feed, with the path of your update key in place of `UPDATE_KEY`:

```sh
native update sign \
  --archive zig-out/package/Sage-0.1.1-macos-update.zip \
  --url https://github.com/wasimxyz/sage/releases/download/v0.1.1/Sage-0.1.1-macos-update.zip \
  --target macos-aarch64 \
  --private-key UPDATE_KEY \
  --output zig-out/package/native-update.json
```

7. Tag the merge commit and push the tag. That also starts the workflow, so cancel its run on GitHub at once, or its publish step fails on the release you make next.
8. Create the draft release with the four files, then publish it:

```sh
cd zig-out/package
cp Sage-0.1.1-macos.dmg Sage.dmg
gh release create v0.1.1 --draft --verify-tag --generate-notes --title "Sage 0.1.1" Sage-0.1.1-macos.dmg Sage.dmg Sage-0.1.1-macos-update.zip native-update.json
gh release edit v0.1.1 --draft=false --latest
```

## Install a release

Open the DMG, drag Sage to Applications, and open it. macOS asks once to confirm, because Sage came from the internet.

Releases up to 0.6.4 are signed ad hoc, and macOS blocks their first launch. On macOS 15 and later, go to System Settings > Privacy & Security and choose **Open Anyway** next to the message about Sage. On earlier versions, Control-click Sage and choose **Open**.

Updates replace the app in place, so keep Sage in a folder you can write to.

## How installed copies update

Sage fetches the feed from `https://github.com/wasimxyz/sage/releases/latest/download/native-update.json` when it starts, and stays quiet unless a newer version exists. A Sage that starts locked waits until you unlock it, as [The app lock](security/lock.md#updates-and-the-lock) explains.

You can also choose **Check for updates** in the Sage menu. Sage Local, the build that `make package-local` makes, has no update feed, so it checks nothing and has no **Check for updates** item.

When a newer version exists, Sage offers **Install Update**. It checks the feed signature against the public key in the app, downloads the ZIP, and checks the ZIP’s size and SHA-256 against the signed feed.

While the ZIP downloads, Sage shows “Updating Sage…” with a progress circle and a **Cancel** button. The Native SDK builds this sheet. `src/update_sheet.zig` replaces one of its private methods, which fixes three problems in Native SDK 0.11.1:

- The SDK attaches the download sheet to the closing “A new version” sheet, so it never shows and the window stays grey until the download ends.
- When Sage’s window is minimized, the SDK shows the sheets as free-standing panels. The download panel then never closes, and the update never installs. Sage brings its window back first instead.
- Its progress bar never shows how much has downloaded.

If a newer SDK renames or changes a method Sage uses, Sage leaves the SDK’s sheet as it is. The tests in `src/update_sheet.zig` fail first, because they check the pinned SDK’s source.

A copy signed with a Developer ID also checks that the new app comes from [the same team](#the-team-cant-change). Then Sage quits, replaces the app, and opens the new one.

If the swap fails, it puts the old app back.

Some limits to know:

- The folder that holds Sage must be writable. Otherwise Sage asks you to move it or update by hand.
- Every update downloads the full app. There are no delta updates, channels, or staged rollouts. The table below has the sizes.
- Updates run only from a packaged `.app`, not from `make dev`.
- macOS remembers microphone access by how the app is signed. An ad hoc build looks like a new app after each update, so macOS asks again. Signed releases share one Developer ID, so macOS asks once more after the first signed update and then keeps the access.

These sizes were measured with Ollama 0.40.19 in Sage 0.6.1. The speech library adds about 150 KB to each file.

| | Whole file | Ollama’s part |
| --- | --- | --- |
| Installed app | 755 MB | 500 MB |
| DMG | 314 MB | 178 MB |
| Update ZIP | 230 MB | 150 MB |
