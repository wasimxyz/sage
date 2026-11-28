import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The Zig tests derive keys with the cheapest Argon2id settings so they stay
// fast. Only a test build may pick those. A Zig test runs only in a test
// build, so it can't check the other branch, and these tests read the source.

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");

function zigFilesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      found.push(...zigFilesUnder(path));
    } else if (name.endsWith(".zig")) {
      found.push(path);
    }
  }
  return found;
}

// Every Zig file in src/, and build.zig.
const zigFiles = [...zigFilesUnder(join(repoRoot, "src")), join(repoRoot, "build.zig")].map(
  (path) => ({ path: relative(repoRoot, path), text: readFileSync(path, "utf8") })
);

// The code a shipping build compiles: each file without its test blocks.
// zig fmt puts a top-level test's first line and its closing brace at the
// start of a line, and indents everything between.
const shippingCode = zigFiles.map(({ path, text }) => ({
  path,
  text: text.replace(/^test\b[^\n]*\{\n[\s\S]*?^\}\n?/gm, ""),
}));

function filesNaming(files: { path: string; text: string }[], pattern: RegExp): string[] {
  return files.flatMap(({ path, text }) => (text.match(pattern) ?? []).map(() => path));
}

test("the shipping code has no test blocks left", () => {
  assert.deepEqual(
    filesNaming(shippingCode, /^test\b/gm),
    [],
    "A top-level test was not cut from the shipping code. Run zig fmt on the file."
  );
});

test("Sage ships with OWASP's Argon2id settings", () => {
  assert.match(
    read("src/vault.zig"),
    /pub const shipping_kdf_params: std\.crypto\.pwhash\.argon2\.Params = \.owasp_2id;/,
    "src/vault.zig no longer sets shipping_kdf_params to OWASP's settings."
  );
  assert.deepEqual(
    filesNaming(zigFiles, /\bowasp_2id\b/g),
    ["src/vault.zig"],
    "Only shipping_kdf_params in src/vault.zig names owasp_2id. Use that constant instead."
  );
});

test("only a test build picks the test settings", () => {
  const vault = read("src/vault.zig");
  // Zig forbids shadowing, so this import fixes what `builtin` means in the
  // whole file.
  assert.match(
    vault,
    /^const builtin = @import\("builtin"\);$/m,
    "src/vault.zig must import builtin, so builtin.is_test is Zig's own test-build flag."
  );
  assert.match(
    vault,
    /^pub const kdf_params: std\.crypto\.pwhash\.argon2\.Params = if \(builtin\.is_test\) test_kdf_params else shipping_kdf_params;$/m,
    "kdf_params must be test_kdf_params only when builtin.is_test, and shipping_kdf_params otherwise."
  );
  assert.match(
    vault,
    /^const test_kdf_params: /m,
    "test_kdf_params must not be pub, so other files reach it only through kdf_params."
  );
  assert.deepEqual(
    filesNaming(zigFiles, /\btest_kdf_params\b/g),
    ["src/vault.zig", "src/vault.zig"],
    "test_kdf_params must appear exactly twice, both in src/vault.zig: at its declaration and in the kdf_params choice. Anywhere else, code may reach it without builtin.is_test."
  );
});

test("every Argon2 run outside the tests uses kdf_params or the stored settings", () => {
  assert.deepEqual(
    filesNaming(shippingCode, /\bargon2\b(?!\.(?:Params|kdf|strHash|strVerify)\b)/g),
    [],
    "Shipping code reaches Argon2 only as std.crypto.pwhash.argon2.kdf, strHash, strVerify, or Params. Don't alias it."
  );
  assert.deepEqual(
    filesNaming(shippingCode, /\bargon2\.kdf\b/g),
    ["src/vault.zig", "src/vault.zig"],
    "Shipping code calls argon2.kdf only in Vault.unwrapWithSecret and Vault.wrapWithSecretParams. Wrap a new slot through wrapWithSecret, or check the new call here."
  );
  assert.deepEqual(
    filesNaming(shippingCode, /\bargon2\.strHash\b/g),
    ["src/lock.zig"],
    "Shipping code calls argon2.strHash only in Lock.setPasswordChecked. Check a new call here."
  );
  assert.deepEqual(
    filesNaming(shippingCode, /\bargon2\.strVerify\b/g),
    ["src/lock.zig"],
    "Shipping code calls argon2.strVerify only in Lock.verify, which reads the settings from the stored hash. Check a new call here."
  );
  assert.deepEqual(
    filesNaming(shippingCode, /\bwrapWithSecretParams\b/g),
    ["src/vault.zig", "src/vault.zig"],
    "Shipping code names wrapWithSecretParams only at its declaration and in wrapWithSecret. Only tests pass it other settings."
  );

  const vault = read("src/vault.zig");
  assert.match(
    vault,
    /return self\.wrapWithSecretParams\(secret, aad, data_key, kdf_params\);/,
    "wrapWithSecret no longer wraps new slots with kdf_params."
  );
  assert.match(
    vault,
    /argon2\.kdf\(\s*self\.allocator,\s*&wrapping_key,\s*secret,\s*&salt,\s*params,\s*\.argon2id,/,
    "wrapWithSecretParams no longer derives the wrapping key with the settings it was given."
  );
  assert.match(
    vault,
    /argon2\.kdf\(\s*self\.allocator,\s*&wrapping_key,\s*secret,\s*&settings\.salt,\s*settings\.params,\s*\.argon2id,/,
    "unwrapWithSecret no longer derives the wrapping key with the settings the slot stores."
  );
  assert.match(
    read("src/lock.zig"),
    /strHash\(next, \.\{\s*\.allocator = self\.allocator,\s*\.params = vault_mod\.kdf_params,/,
    "setPassword no longer hashes the password with vault_mod.kdf_params."
  );
});
