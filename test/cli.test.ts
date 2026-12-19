import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { fixture, projectRoot } from "./helpers.ts";

const execFileAsync = promisify(execFile);
const cliPath = join(projectRoot, "src", "cli.ts");

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function cli(args: string[]): Promise<CliResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliPath, ...args], {
      cwd: projectRoot,
    });
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof failed.code === "number" ? failed.code : 1,
      stdout: failed.stdout ?? "",
      stderr: failed.stderr ?? "",
    };
  }
}

test("--help prints usage and every command", async () => {
  const result = await cli(["--help"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout, /Usage:/);
  for (const needle of ["serve", "check", "seed", "--port", "--delay", "--cors", "--persist", "--reset", "--resource", "--count"]) {
    assert.ok(result.stdout.includes(needle), `help should mention ${needle}`);
  }
});

test("no arguments prints help to stderr and exits 2", async () => {
  const result = await cli([]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Usage:/);
});

test("--version prints the package version", async () => {
  const result = await cli(["--version"]);
  assert.equal(result.code, 0);
  assert.match(result.stdout.trim(), /^apiforge \d+\.\d+\.\d+$/);
});

test("check accepts a valid spec", async () => {
  const result = await cli(["check", fixture("users-spec.json")]);
  assert.equal(result.code, 0);
  assert.equal(result.stdout.trim(), "ok: 2 resource(s), 5 seed record(s)");
});

test("check exits 1 and lists problems for an invalid spec", async () => {
  const result = await cli(["check", fixture("invalid-spec.json")]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /is invalid:/);
  assert.match(result.stderr, /duplicate resource name "users"/);
});

test("check reports a missing file", async () => {
  const result = await cli(["check", fixture("missing.json")]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /file not found/);
});

test("seed is deterministic with --seed and only touches the chosen resource", async () => {
  const args = ["seed", fixture("users-spec.json"), "--resource", "users", "--count", "5", "--seed", "7"];
  const first = await cli(args);
  const second = await cli(args);
  assert.equal(first.code, 0);
  assert.equal(first.stdout, second.stdout);

  const parsed = JSON.parse(first.stdout) as {
    resources: { name: string; idField: string; seed: Record<string, unknown>[] }[];
  };
  const users = parsed.resources.find((resource) => resource.name === "users")!;
  const posts = parsed.resources.find((resource) => resource.name === "posts")!;
  assert.equal(users.seed.length, 5);
  assert.deepEqual(users.seed.map((record) => record.id), [1, 2, 3, 4, 5]);
  assert.equal(posts.seed.length, 2);
});

test("seed rejects an unknown resource", async () => {
  const result = await cli(["seed", fixture("users-spec.json"), "--resource", "nope"]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /resource "nope" not found/);
  assert.match(result.stderr, /users, posts/);
});

test("seed requires --resource", async () => {
  const result = await cli(["seed", fixture("users-spec.json")]);
  assert.equal(result.code, 2);
  assert.match(result.stderr, /--resource/);
});

test("unknown commands and flags are usage errors", async () => {
  const command = await cli(["frobnicate"]);
  assert.equal(command.code, 2);
  assert.match(command.stderr, /unknown command "frobnicate"/);

  const flag = await cli(["check", fixture("users-spec.json"), "--nope"]);
  assert.equal(flag.code, 2);
  assert.match(flag.stderr, /unknown option "--nope"/);
});

test("serve validates its arguments before listening", async () => {
  const missing = await cli(["serve"]);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /serve needs exactly one spec file/);

  const badSpec = await cli(["serve", fixture("missing.json")]);
  assert.equal(badSpec.code, 1);
  assert.match(badSpec.stderr, /cannot read spec file/);
});
