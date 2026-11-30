import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

// The entitlement keys an entitlements plist turns on.
function entitlementKeys(path: string): string[] {
  const plist = read(path);
  const keys = [...plist.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map(
    (match) => match[1]
  );
  const allKeys = [...plist.matchAll(/<key>([^<]+)<\/key>/g)].map(
    (match) => match[1]
  );
  assert.deepEqual(
    allKeys,
    keys,
    `${path} sets an entitlement to something other than true.`
  );
  return keys;
}

// Shell commands with their `\` line continuations joined and comments dropped.
function commands(path: string): string[] {
  return read(path)
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

test("the app asks only for the microphone", () => {
  assert.deepEqual(
    entitlementKeys("scripts/entitlements/sage.plist"),
    ["com.apple.security.device.audio-input"],
    "scripts/entitlements/sage.plist changed. Every entitlement weakens the hardened runtime for the whole app, and get-task-allow fails notarization."
  );
});

test("Node asks only for its JIT", () => {
  assert.deepEqual(
    entitlementKeys("scripts/entitlements/node.plist"),
    ["com.apple.security.cs.allow-jit"],
    "scripts/entitlements/node.plist changed. V8 needs only allow-jit. Node's upstream file also has get-task-allow, which fails notarization, and disable-library-validation, which lets it load code from any team."
  );
});

test("Developer ID signing uses the hardened runtime and never --deep", () => {
  const lines = commands("scripts/sign-app.sh");
  const identitySigns = lines.filter((line) =>
    /codesign .*--sign "\$identity"/.test(line)
  );
  assert.ok(
    identitySigns.length >= 4,
    "sign-app.sh no longer signs the libraries, the helper programs, and the app with SAGE_SIGN_IDENTITY."
  );
  for (const line of identitySigns) {
    assert.doesNotMatch(
      line,
      /--deep/,
      `sign-app.sh signs with --deep, which gives every file the same options: ${line}`
    );
    assert.match(
      line,
      /--timestamp/,
      `sign-app.sh signs without a secure timestamp, which notarization needs: ${line}`
    );
  }

  const programs = identitySigns.filter((line) =>
    line.includes("--options runtime")
  );
  assert.equal(
    programs.length,
    3,
    "sign-app.sh should give the hardened runtime to Node, Ollama's programs, and the app, and to nothing else."
  );
  assert.ok(
    identitySigns.some(
      (line) =>
        line.includes("--options runtime") &&
        line.includes("node.plist") &&
        line.includes(".node")
    ),
    "sign-app.sh no longer signs Node with the hardened runtime and node.plist."
  );
  assert.ok(
    identitySigns.some(
      (line) =>
        line.includes("--options runtime") &&
        line.includes("sage.plist") &&
        line.endsWith('"$app"')
    ),
    "sign-app.sh no longer signs the app itself last with the hardened runtime and sage.plist."
  );
  for (const line of identitySigns) {
    const entitlements = line.match(/--entitlements "([^"]+)"/)?.[1];
    if (entitlements) {
      assert.match(
        entitlements,
        /\/(node|sage)\.plist$/,
        `sign-app.sh gives entitlements from an unexpected file: ${line}`
      );
    }
  }

  const appSign = identitySigns.findIndex((line) => line.endsWith('"$app"'));
  assert.equal(
    appSign,
    identitySigns.length - 1,
    "sign-app.sh must sign the app after everything inside it, or the app's seal covers old signatures."
  );
});

test("the signing key is on the runner only while the app is signed", () => {
  const workflow = read(".github/workflows/release.yml");
  const steps = workflow.split(/\n {6}- /);
  const stepNamed = (name: string) =>
    steps.findIndex((step) => step.includes(`name: ${name}\n`));

  const pack = stepNamed("Package the app");
  const importCert = stepNamed("Import the signing certificate");
  const archive = stepNamed("Sign, notarize, and archive");
  assert.ok(
    pack >= 0 && importCert >= 0 && archive >= 0,
    "release.yml no longer has the package, import, and sign steps."
  );
  assert.ok(
    pack < importCert && importCert < archive,
    "release.yml must package the app, then import the certificate, then sign and notarize."
  );
  assert.match(steps[pack], /run: make package$/m);
  assert.doesNotMatch(
    steps[pack],
    /secrets\./,
    "The Package the app step runs npm install scripts, so it must not get any secret."
  );
  assert.match(steps[importCert], /import-signing-certificate\.sh/);
  assert.match(steps[archive], /run: make release-archive/);

  const cleanup = stepNamed("Remove the signing certificate");
  assert.equal(
    cleanup,
    archive + 1,
    "release.yml must remove the signing certificate right after signing, so no later step can sign with it or read the notary key."
  );
  assert.match(
    steps[cleanup],
    /if: always\(\)/,
    "The Remove the signing certificate step must run even when an earlier step failed."
  );
  assert.match(
    steps[cleanup],
    /security delete-keychain "\$keychain"/,
    "The Remove the signing certificate step no longer deletes the keychain."
  );
  assert.match(
    steps[cleanup],
    /keychain="\$RUNNER_TEMP\/sage-signing\.keychain-db"/,
    "The Remove the signing certificate step must find the keychain by its fixed path, so it also cleans up after a failed import."
  );
  assert.match(
    read("scripts/import-signing-certificate.sh"),
    /keychain="\$RUNNER_TEMP\/sage-signing\.keychain-db"/,
    "import-signing-certificate.sh puts the keychain somewhere the Remove the signing certificate step does not look."
  );
  assert.match(
    steps[cleanup],
    /sage-notary\.p8/,
    "The Remove the signing certificate step no longer deletes the notary key."
  );

  for (const [index, step] of steps.entries()) {
    if (
      /secrets\.(MACOS_CERTIFICATE|NOTARY_API)/.test(step) &&
      index !== importCert &&
      index !== archive &&
      !step.includes("name: Check the signing secrets\n")
    ) {
      assert.fail(
        `A signing secret reaches a step that does not sign: ${step.split("\n")[0]}`
      );
    }
  }
});

test("the update ZIP is made from the notarized app", () => {
  const makefile = read("Makefile");
  const recipe = makefile.match(/\nrelease-archive:\n((?:\t.*\n)+)/)?.[1];
  assert.ok(recipe, "The Makefile has no release-archive target.");
  const order = [
    "scripts/sign-app.sh",
    "scripts/notarize.sh",
    "scripts/archive-packaged-app.sh",
    "scripts/update-archive-packaged-app.sh",
    "scripts/check-signed-app.sh",
  ].map((script) => recipe.indexOf(script));
  assert.ok(
    order.every((index) => index >= 0),
    "release-archive no longer runs every signing, notarizing, and archive script."
  );
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
    "release-archive must sign, notarize the app, build the DMG, build the update ZIP from the stapled app, then check them."
  );
});

test("third-party actions are pinned to a commit", () => {
  for (const path of [
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
  ]) {
    for (const match of read(path).matchAll(/uses:\s*([^\s#]+)/g)) {
      const action = match[1];
      if (action.startsWith("actions/")) {
        continue;
      }
      assert.match(
        action,
        /@[0-9a-f]{40}$/,
        `${path} uses ${action} by tag. The release job holds the signing key, and a tag can be moved to other code.`
      );
    }
  }
});
