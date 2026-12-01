import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

// sign-app.sh signs a scratch file first, to learn the identity's team and
// certificate. It ships nowhere, so it needs no secure timestamp.
const probeSign =
  'codesign --force --timestamp=none --sign "$identity" "$work/probe"';

test("Developer ID signing uses the hardened runtime and never --deep", () => {
  const lines = commands("scripts/sign-app.sh");
  assert.equal(
    lines.filter((line) => line.includes("--timestamp=none")).join("\n"),
    probeSign,
    "sign-app.sh signs something other than its scratch file without a secure timestamp."
  );
  const identitySigns = lines.filter(
    (line) => /codesign .*--sign "\$identity"/.test(line) && line !== probeSign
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
      /--timestamp( |$)/,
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
        line.includes('--entitlements "$app_entitlements"') &&
        line.endsWith('"$app"')
    ),
    "sign-app.sh no longer signs the app itself last with the hardened runtime and its own entitlements."
  );
  for (const line of identitySigns) {
    const entitlements = line.match(/--entitlements "([^"]+)"/)?.[1];
    if (entitlements) {
      assert.match(
        entitlements,
        /^(\$app_entitlements|.*\/(node|sage)\.plist)$/,
        `sign-app.sh gives entitlements from an unexpected file: ${line}`
      );
    }
  }
  const appEntitlements = lines
    .filter((line) => line.startsWith("app_entitlements="))
    .map((line) => line.slice("app_entitlements=".length));
  assert.deepEqual(
    appEntitlements,
    ['"$entitlements/sage.plist"', '"$work/sage.plist"'],
    "The app's entitlements must be sage.plist, or the copy of it that gets the Keychain entitlements."
  );

  const appSign = identitySigns.findIndex((line) => line.endsWith('"$app"'));
  assert.equal(
    appSign,
    identitySigns.length - 1,
    "sign-app.sh must sign the app after everything inside it, or the app's seal covers old signatures."
  );
});

// Every release must come from this team, as docs/release.md explains.
const team = "69W23TSYRN";

test("only a build with a checked profile gets the Keychain entitlements", () => {
  const checkProfile = commands("scripts/check-profile.sh");
  const signers = checkProfile.indexOf(
    'security cms -D -h 0 -n -i "$profile" >"$work/signers" 2>"$work/err" ||'
  );
  const decode = checkProfile.findIndex((line) =>
    line.startsWith('security cms -D -i "$profile" -o "$plist"')
  );
  assert.ok(
    signers >= 0 && decode > signers,
    "check-profile.sh must check Apple's signature before it reads the profile. Decoding alone doesn't check it."
  );
  for (const required of [
    '[ "$signers" = 1 ] ||',
    '[ "$signed_by" = "Mac OS X Provisioning Profile Signing" ] ||',
    "[ \"$status\" = GoodSignature ] ||",
  ]) {
    assert.ok(
      checkProfile
        .slice(signers, decode)
        .some((line) => line.startsWith(required)),
      `check-profile.sh no longer requires one good signature from Apple: ${required}`
    );
  }

  const lines = commands("scripts/sign-app.sh");
  const start = lines.indexOf('if [ -f "$profile" ]; then');
  assert.ok(
    start >= 0,
    "sign-app.sh no longer checks the profile in an if block of its own."
  );
  assert.equal(
    lines[start + 1],
    'sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id"',
    "sign-app.sh must check the profile before the app gets the Keychain entitlements."
  );
  // The identity's certificate is checked before any of the app is signed.
  const probe = lines.indexOf(probeSign);
  const signerCheck = lines.indexOf(
    'if ! sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" --signer "$work/probe"; then'
  );
  const firstAppSign = lines.findIndex(
    (line) =>
      /codesign .*--sign "\$identity"/.test(line) && line !== probeSign
  );
  assert.ok(
    start < probe && probe < signerCheck && signerCheck < firstAppSign,
    "sign-app.sh must check that the profile lists the identity's certificate before it signs any of the app."
  );
  assert.deepEqual(
    lines
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line === "use_profile=true")
      .map(({ index }) => index),
    [lines.indexOf("fi", signerCheck) + 1],
    "sign-app.sh may use the profile only right after the identity's certificate passes."
  );

  const use = lines.indexOf('if [ "$use_profile" = true ]; then');
  const end = lines.indexOf("fi", use);
  assert.ok(
    use > signerCheck && end > use,
    "sign-app.sh no longer adds the Keychain entitlements in an if block of their own."
  );
  const profileLines =
    /keychain-access-groups|application-identifier|team-identifier|\$work\/sage\.plist|"\$profile" >/;
  for (const [index, line] of lines.entries()) {
    if (profileLines.test(line)) {
      assert.ok(
        index > use && index < end,
        `sign-app.sh uses the profile or a Keychain entitlement outside the block for a checked profile and identity: ${line}`
      );
    }
  }
  // cp gives the copy a quarantine attribute, even with -X.
  assert.ok(
    lines
      .slice(use, end)
      .includes('cat "$profile" >"$contents/embedded.provisionprofile"'),
    "sign-app.sh must write the app's profile as a new file, so it gets no quarantine attribute."
  );

  // An ad hoc build, or one whose profile is gone, never carries a profile
  // from an earlier build.
  const remove = lines.indexOf('rm -f "$contents/embedded.provisionprofile"');
  const adHoc = lines.indexOf('if [ -z "$identity" ]; then');
  assert.ok(
    remove >= 0 && remove < adHoc,
    "sign-app.sh must remove a leftover embedded.provisionprofile before it signs."
  );
  assert.equal(
    lines.filter((line) => line === 'codesign --force --deep --sign - "$app"')
      .length,
    1,
    "sign-app.sh changed how it signs an ad hoc build."
  );

  const appSign = lines.findIndex(
    (line) => line.includes("--options runtime") && line.endsWith('"$app"')
  );
  const appCheck = lines.indexOf(
    'sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" "$app"'
  );
  assert.ok(
    appCheck > appSign &&
      lines[appCheck - 1] === 'if [ "$use_profile" = true ]; then',
    "sign-app.sh must check the signed app against its profile."
  );

  const check = read("scripts/check-signed-app.sh");
  assert.match(
    check,
    /^profile="\$root\/scripts\/profiles\/\$bundle_id\.provisionprofile"$/m,
    "check-signed-app.sh must check a release against the checkout's profile."
  );
  for (const target of ['"$app"', '"$work/$(basename "$app")"']) {
    assert.ok(
      check.includes(
        `sh "$root/scripts/check-profile.sh" "$profile" "$bundle_id" ${target}`
      ),
      `check-signed-app.sh no longer checks the profile in ${target}. A release without it can't read a journal key that Touch ID has moved.`
    );
  }
});

// The property list in a provisioning profile, which is a signed message
// whose content is this XML.
function profilePlist(path: string): string {
  const bytes = readFileSync(join(repoRoot, path)).toString("latin1");
  const start = bytes.indexOf("<?xml");
  const end = bytes.indexOf("</plist>");
  assert.ok(start >= 0 && end > start, `${path} holds no property list.`);
  return bytes.slice(start, end + "</plist>".length);
}

// The text of the value after <key>name</key>: "true" or "false", or what
// is inside its element.
function plistValue(plist: string, name: string): string | undefined {
  const key = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = plist.match(
    new RegExp(`<key>${key}</key>\\s*(?:<(true|false)/>|<(\\w+)>([\\s\\S]*?)</\\2>)`)
  );
  return match?.[1] ?? match?.[3];
}

function plistStrings(text: string | undefined): string[] {
  return [...(text ?? "").matchAll(/<string>([^<]*)<\/string>/g)].map(
    (match) => match[1]
  );
}

test("the committed profiles are Developer ID profiles for Sage and Sage Local", () => {
  const appId = JSON.parse(read("app.json")).id;
  const localId = read("Makefile").match(
    /Set :CFBundleIdentifier ([\w.-]+)" "zig-out\/local\/Sage Local\.app/
  )?.[1];
  assert.ok(localId, "The Makefile no longer sets Sage Local's bundle id.");
  const ids = [appId, localId];
  // Hidden files, such as the .DS_Store Finder writes, are gitignored.
  assert.deepEqual(
    readdirSync(join(repoRoot, "scripts/profiles"))
      .filter((name) => !name.startsWith("."))
      .sort(),
    ids.map((id) => `${id}.provisionprofile`).sort(),
    "scripts/profiles must hold one profile for each bundle id, named after it."
  );

  const fiveYears = new Date();
  fiveYears.setUTCFullYear(fiveYears.getUTCFullYear() + 5);
  for (const id of ids) {
    const path = `scripts/profiles/${id}.provisionprofile`;
    const plist = profilePlist(path);
    assert.deepEqual(
      plistStrings(plistValue(plist, "TeamIdentifier")),
      [team],
      `${path} is for another team. Installed copies accept updates only from ${team}.`
    );
    assert.equal(
      plistValue(plist, "com.apple.application-identifier"),
      `${team}.${id}`,
      `${path} is for another app.`
    );
    assert.equal(plistValue(plist, "com.apple.developer.team-identifier"), team);
    assert.ok(
      plistStrings(plistValue(plist, "keychain-access-groups")).some(
        (group) => group === `${team}.*` || group === `${team}.${id}`
      ),
      `${path} doesn't allow the Keychain access group ${team}.${id}.`
    );
    assert.deepEqual(plistStrings(plistValue(plist, "Platform")), ["OSX"]);
    assert.equal(
      plistValue(plist, "ProvisionsAllDevices"),
      "true",
      `${path} is not a Developer ID profile.`
    );
    assert.equal(
      plistValue(plist, "ProvisionedDevices"),
      undefined,
      `${path} lists devices, so it is a development profile.`
    );
    assert.equal(
      plistValue(plist, "get-task-allow"),
      undefined,
      `${path} allows debugging, which notarization refuses.`
    );
    const expires = new Date(plistValue(plist, "ExpirationDate") ?? "");
    assert.ok(
      expires >= fiveYears,
      `${path} expires ${expires.toISOString()}, in under five years. Installed copies stop opening when it does, so make a new one as docs/release.md explains.`
    );
  }
});

type Job = { id: string; header: string; steps: string[] };

// Text with its comment lines dropped.
function dropComments(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.trim().startsWith("#"))
    .join("\n");
}

// release.yml's text before `jobs:`. Its `env` and `permissions` reach every
// job.
function releaseTop(): string {
  const workflow = read(".github/workflows/release.yml");
  const jobs = workflow.indexOf("\njobs:\n");
  assert.ok(jobs >= 0, "release.yml has no jobs: line.");
  return workflow.slice(0, jobs);
}

// release.yml's jobs in order. The header is the job's text before its first
// step, and each step is its text from the line that starts with `-`.
function releaseJobs(): Job[] {
  const workflow = read(".github/workflows/release.yml");
  const body = workflow.slice(workflow.indexOf("\njobs:\n") + 1);
  return body
    .split(/\n(?= {2}[\w-]+:\n)/)
    .slice(1)
    .map((text) => {
      const [header, ...steps] = text.split(/\n {6}- /);
      return { id: header.match(/^ {2}([\w-]+):/)?.[1] ?? "", header, steps };
    });
}

function jobWithStep(jobs: Job[], name: string): Job {
  const job = jobs.find((candidate) =>
    candidate.steps.some((step) => step.includes(`name: ${name}\n`))
  );
  assert.ok(job, `release.yml no longer has a step named ${name}.`);
  return job;
}

function stepIndex(job: Job, name: string): number {
  return job.steps.findIndex((step) => step.includes(`name: ${name}\n`));
}

// A job's text with its comments dropped.
function code(job: Job): string {
  return dropComments([job.header, ...job.steps].join("\n"));
}

function text(job: Job): string {
  return [job.header, ...job.steps].join("\n");
}

// The secrets a workflow text names in its ${{ }} expressions, in capitals,
// because GitHub ignores case in secret names. A use with no plain name, such
// as toJSON(secrets) or `secrets: inherit`, could be any secret, so it is "*".
// Comments count, because GitHub fills in expressions in a run script's
// comments too.
function secretsIn(workflowText: string): string[] {
  const names: string[] = [];
  for (const [, expression] of workflowText.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) {
    for (const match of expression.matchAll(
      /\bsecrets\b(?:\s*\.\s*(\w+)|\s*\[\s*(['"])(\w+)\2\s*\])?/gi
    )) {
      names.push((match[1] ?? match[3] ?? "*").toUpperCase());
    }
  }
  if (/^\s*secrets:/m.test(workflowText)) {
    names.push("*");
  }
  return names;
}

function usesSigningSecret(workflowText: string): boolean {
  return secretsIn(workflowText).some(
    (name) => name === "*" || /^(MACOS_CERTIFICATE|NOTARY_API)/.test(name)
  );
}

// The release-archive recipe. The match also fails when the target depends on
// another target.
function releaseArchiveRecipe(): string {
  const recipe = read("Makefile").match(/\nrelease-archive:\n((?:\t.*\n)+)/)?.[1];
  assert.ok(
    recipe,
    "The Makefile has no release-archive target, or the target now depends on another one."
  );
  return recipe;
}

// The scripts a job runs, followed through `make release-archive` and through
// scripts that run other scripts.
function scriptsRunBy(jobCode: string): string[] {
  const scripts = new Set<string>();
  const texts = [jobCode];
  if (/\bmake release-archive\b/.test(jobCode)) {
    texts.push(releaseArchiveRecipe());
  }
  for (let next = texts.pop(); next !== undefined; next = texts.pop()) {
    for (const [script] of dropComments(next).matchAll(/scripts\/[\w-]+\.sh/g)) {
      if (!scripts.has(script)) {
        scripts.add(script);
        texts.push(read(script));
      }
    }
  }
  return [...scripts];
}

// A package manager, Node, or the Native SDK CLI. The check on scripts also
// catches make, and leaves out Node, because sign-app.sh signs Node without
// running it.
const runsPackages =
  /\b(npm|npx|pnpm|yarn|bunx?|corepack|deno|node)\b|\bnative\s/;
const scriptRunsPackages =
  /\b(npm|npx|pnpm|yarn|bunx?|corepack|deno)\b|\bnative\s+[a-z]|\bmake\s/;
const signJobActions =
  /^actions\/(checkout|download-artifact|upload-artifact)@/;

test("the signing key is on a runner that installs no npm package", () => {
  const jobs = releaseJobs();
  const build = jobWithStep(jobs, "Package the app");
  const sign = jobWithStep(jobs, "Import the signing certificate");
  const check = jobWithStep(jobs, "Check the signing secrets");
  assert.notEqual(
    sign.id,
    build.id,
    "release.yml must sign on a runner of its own, not the one that ran npm install scripts."
  );
  assert.notEqual(
    check.id,
    build.id,
    "The signing secrets must be checked in a job of their own, not the one that runs npm install scripts."
  );
  assert.match(
    build.header,
    new RegExp(`needs: \\[?[^\\n]*\\b${check.id}\\b`),
    "The build job must wait for the signing secrets check, so a missing secret fails before the long build."
  );
  assert.match(
    sign.header,
    new RegExp(`needs: \\[?[^\\n]*\\b${build.id}\\b`),
    "The sign job must wait for the build job, which packages the app."
  );

  // A runner gets every secret its job uses when the job starts, so a
  // process left running by npm code could read them from its memory.
  const top = releaseTop();
  assert.deepEqual(
    secretsIn(top),
    [],
    "release.yml gives a secret to every job, so the build job, which runs npm install scripts, gets it too."
  );
  assert.match(
    top,
    /^permissions: \{\}$/m,
    "release.yml must give the token no scopes by default, so a job without its own permissions, like the build job, can't write."
  );
  assert.deepEqual(
    secretsIn(text(build)),
    [],
    "The build job runs npm install scripts, so it must not use any secret."
  );
  assert.doesNotMatch(
    build.header,
    /: write/,
    "The build job runs npm install scripts, so its token must not be able to write."
  );

  for (const job of jobs) {
    if (!usesSigningSecret(text(job))) {
      continue;
    }
    const jobCode = code(job);
    const why = `The ${job.id} job uses a signing secret`;
    for (const [, action] of jobCode.matchAll(/uses:\s*([^\s#]+)/g)) {
      assert.match(
        action,
        signJobActions,
        `${why}, so it may use only actions/checkout, actions/download-artifact, and actions/upload-artifact, not ${action}.`
      );
    }
    assert.doesNotMatch(
      jobCode,
      runsPackages,
      `${why}, so it must not install or run an npm package.`
    );
    for (const [line] of jobCode.matchAll(/\bmake\b.*/g)) {
      assert.equal(
        line,
        "make release-archive",
        `${why}, so the only make it may run is make release-archive, which installs nothing.`
      );
    }
    assert.doesNotMatch(
      jobCode,
      /continue-on-error/,
      `${why}, so a step that fails, such as unpack-app.sh refusing the tar, must stop it.`
    );
    for (const script of scriptsRunBy(jobCode)) {
      assert.doesNotMatch(
        dropComments(read(script)),
        scriptRunsPackages,
        `${why} and runs ${script}, so that script must not install or run an npm package.`
      );
    }
  }
  for (const line of releaseArchiveRecipe().trimEnd().split("\n")) {
    assert.match(
      line,
      /^\tsh scripts\/[\w-]+\.sh( zig-out\/package\/Sage\.app)?$/,
      `make release-archive runs in the sign job, so it may only run scripts: ${line.trim()}`
    );
  }

  const pack = stepIndex(build, "Package the app");
  assert.match(build.steps[pack], /run: make package$/m);

  const unpack = stepIndex(sign, "Unpack the app");
  const importCert = stepIndex(sign, "Import the signing certificate");
  const archive = stepIndex(sign, "Sign, notarize, and archive");
  assert.ok(
    unpack >= 0 && unpack < importCert && importCert < archive,
    "The sign job must unpack the app, then import the certificate, then sign and notarize."
  );
  assert.match(
    sign.steps[unpack],
    /run: sh scripts\/unpack-app\.sh "\$RUNNER_TEMP\/app\/Sage\.app\.tar" zig-out\/package$/m,
    "The Unpack the app step must run unpack-app.sh, which refuses a tar with anything but Sage.app or a link out of it, because the build job that made it ran npm code."
  );
  assert.match(sign.steps[importCert], /import-signing-certificate\.sh/);
  assert.match(sign.steps[archive], /run: make release-archive/);

  const steps = sign.steps;
  const cleanup = stepIndex(sign, "Remove the signing certificate");
  assert.equal(
    cleanup,
    archive + 1,
    "The sign job must remove the signing certificate right after signing, so no later step can sign with it or read the notary key."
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

  for (const job of jobs) {
    assert.ok(
      !usesSigningSecret(job.header),
      `The ${job.id} job gives a signing secret to every step.`
    );
    for (const [index, step] of job.steps.entries()) {
      const signs =
        job === sign && (index === importCert || index === archive);
      if (
        usesSigningSecret(step) &&
        !signs &&
        !step.includes("name: Check the signing secrets\n")
      ) {
        assert.fail(
          `A signing secret reaches a step that does not sign: ${step.split("\n")[0]}`
        );
      }
    }
  }
});

test("the update ZIP is made from the notarized app", () => {
  const recipe = releaseArchiveRecipe();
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
        `${path} uses ${action} by tag. The sign job holds the signing key, and a tag can be moved to other code.`
      );
    }
  }
});
