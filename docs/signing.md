# Signing and notarization

This page explains how Sage is signed and notarized: the secrets and profiles it needs, how to sign a build on your Mac, and what each signing script does. [Releasing Sage](release.md) covers the release itself.

macOS opens a downloaded app without a warning only when Apple has notarized it. Releases up to 0.6.4 were signed ad hoc, so macOS blocked them with **“Sage” Not Opened** and offered only **Move to Trash** and **Done**.

The release workflow signs Sage with a Developer ID Application certificate. Then it sends the app and the DMG to Apple’s notary service and staples each ticket to it, so Gatekeeper can check Sage even without a network connection. [What each script does](#what-each-script-does) says what each script signs.

## The secrets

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

## The team can’t change

A signed copy of Sage accepts an update only when the same team signed it. So every release must come from the same Apple Developer team, or installed copies can never update again. Copies from before the first signed release have no team to check, so they accept the first signed update.

## The provisioning profiles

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

## Sign a build on your Mac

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

## What each script does

The scripts are in `scripts/`. [Packaging](../scripts/README.md#packaging) has the order they run in.

### Signing the app

`sign-app.sh` signs a finished app. With no `SAGE_SIGN_IDENTITY`, it signs ad hoc, as every local build does. With a Developer ID Application identity there, it signs each piece of code from the inside out and never passes `--deep`, as Apple asks:

- **Libraries**: `libSageSpeech.dylib`, Ollama’s MLX libraries, and the `.node` file in the agent get a secure timestamp and nothing else.
- **Programs**: Node.js and the programs at the top of `Contents/Resources/ollama/` also get the hardened runtime and an identifier made from the bundle id. Node.js gets `entitlements/node.plist` too, which allows only its JIT.
- **The app**: signed last, with the hardened runtime and `entitlements/sage.plist`, which allows only the microphone.

`sign-app.sh` stops on any other program, even in an ad hoc build, so `make package-local` finds a new one long before a release does.

Apple’s bundle layout puts programs in `Contents/MacOS` or `Contents/Helpers` and libraries in `Contents/Frameworks`. Ollama’s tree needs its subfolders, so Sage keeps Node.js and Ollama in `Contents/Resources`, as Ollama’s own notarized app does.

### Adding the provisioning profile

When `scripts/profiles/` (or `SAGE_PROFILE_DIR`) has a profile named after the app’s bundle id, a Developer ID build also does this:

1. It checks the profile with `check-profile.sh`.
2. It signs a scratch file, to learn which team and certificate the identity signs with.
3. If that team isn’t the profile’s, it leaves the profile out and signs the app as if there were none.
4. If the profile doesn’t list that certificate, it stops before it signs any of the app.
5. It writes the profile to `Contents/embedded.provisionprofile` as a new file, so the copy doesn’t get the quarantine attribute a browser gave the download.
6. It signs the app with `sage.plist` plus three Keychain entitlements: the application identifier, the team, and one Keychain access group, `TEAM.<bundle id>`.
7. It checks the signed app with `check-profile.sh`.

A Developer ID build with no profile, or with one for another team, signs the app with only `sage.plist` and carries no profile. An ad hoc build carries no profile and gets no entitlements. macOS won’t open an app that claims the Keychain entitlements without a profile that allows them.

### Checking a profile

`check-profile.sh PROFILE BUNDLE_ID [APP]` refuses a profile that:

- Apple didn’t sign, or that changed since
- isn’t for exactly `TEAM.BUNDLE_ID`
- doesn’t allow that Keychain access group
- isn’t a Developer ID profile for macOS
- expires in under five years

With an app, it also checks that the app carries that exact profile, that a certificate the profile lists signed it, and that it claims no other entitlements. With `--signer FILE` in place of the app, the one other check is that a certificate the profile lists signed that file.

### Notarizing

`notarize.sh` sends a signed `.app` or DMG to Apple’s notary service, then staples the ticket to it. It reads `SAGE_NOTARY_PROFILE`, a notarytool Keychain profile, or the `SAGE_NOTARY_KEY`, `SAGE_NOTARY_KEY_ID`, and `SAGE_NOTARY_ISSUER` that the release workflow sets. It prints Apple’s log for every submission.

Apple can’t staple a ZIP, so for an app, `notarize.sh` uploads a ZIP and staples the app itself. It runs `syspolicy_check notary-submission` first, which runs the notary service’s checks before the long upload. That check warns about each file of code in `Contents/Resources`, so `notarize.sh` stops only on a finding worse than a warning.

On GitHub’s macOS runners, that check also gives an “Internal Xprotect Error” for any app, even a small signed one, and a Mac doesn’t. That means the check itself failed, so `notarize.sh` doesn’t stop on it, and the notary service still runs its own malware scan.

On macOS 27.2.1, the check also says “Gatekeeper rejected this file” for any app that isn’t notarized yet, which is every app `notarize.sh` sends. So `notarize.sh` asks Gatekeeper for its reason with `spctl`, and goes on only when it is “Unnotarized Developer ID”. On that macOS, an app signed without the hardened runtime or a secure timestamp gives the same answer, so only the notary service finds those, after the upload.

`notarize.sh` stops on every other finding worse than a warning.

### The other signing scripts

`check-signed-app.sh` checks that Gatekeeper accepts the app and the DMG as notarized, and that the app in the update ZIP carries its ticket. It also runs the signature check the updater runs on a download, with the app’s own team. Last, it runs `check-profile.sh` on the app and on the app in the ZIP, with the checkout’s profile.

`unpack-app.sh` runs only in the release workflow’s sign job, before the certificate is imported. It unpacks the app the build job packed, and stops if the tar holds anything but `Sage.app` or a link in the app points outside it or to nothing. `codesign` writes through links, so such a link could change files on the runner while the key is loaded.

`import-signing-certificate.sh` runs only in the release workflow’s sign job, on a runner that installs no npm package. It puts the certificate in a temporary keychain and writes the notary key beside it, as [The secrets](#the-secrets) explains.

### The signing tests

`make test` runs `security-tests/signing.test.ts`, which checks that:

- the two entitlements files hold only what they should
- Developer ID signing uses a timestamp and never `--deep`
- only a build whose profile and identity pass `check-profile.sh`, Apple’s signature included, gets the Keychain entitlements
- both committed profiles have the right app id and team, list no devices, and don’t expire in under five years
- the release workflow signs in a job that installs no npm package, even in the scripts it runs
- the update ZIP is made from the notarized app
- third-party actions are pinned to a commit

It also runs these tests, which skip on Linux:

- `sign-app.test.sh` runs `sign-app.sh` on a fake app with a stub `codesign`. It tries the app with and without a fixture profile, with an identity from another team, and with a certificate the profile doesn’t list.
- `check-profile.test.sh` gives `check-profile.sh` fixture profiles and apps that would stop Sage from opening. It also checks the committed Sage Local profile, and a copy with one byte changed, with the real `security` command.
- `unpack-app.test.sh` gives `unpack-app.sh` tars that try to reach outside the app.
- `notarize.test.sh` runs `notarize.sh` with a stub `syspolicy_check` that prints what a runner and a Mac gave, and stub Gatekeeper and notary tools.
