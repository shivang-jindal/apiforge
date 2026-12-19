import assert from "node:assert/strict";
import test from "node:test";
import { parseArgv } from "../src/args.ts";

test("parses commands, positionals, values and booleans", () => {
  const parsed = parseArgv(["--port", "4400", "--cors", "spec.json"], {
    values: ["port"],
    booleans: ["cors"],
  });
  assert.equal(parsed.command, "spec.json");
  assert.equal(parsed.flags.get("port"), "4400");
  assert.equal(parsed.flags.get("cors"), true);
});

test("inline values and -- are supported", () => {
  const parsed = parseArgv(["spec.json", "--port=0", "--", "--not-a-flag"], { values: ["port"] });
  assert.equal(parsed.command, "spec.json");
  assert.equal(parsed.flags.get("port"), "0");
  assert.deepEqual(parsed.positionals, ["--not-a-flag"]);
});

test("a value option does not take the next option as its value", () => {
  assert.throws(
    () => parseArgv(["--persist", "--reset", "spec.json"], { values: ["persist"], booleans: ["reset"] }),
    /--persist needs a value/,
  );
});

test("unknown options and missing values are usage errors", () => {
  assert.throws(() => parseArgv(["--nope"]), /unknown option/);
  assert.throws(() => parseArgv(["--port"], { values: ["port"] }), /needs a value/);
  assert.throws(() => parseArgv(["--cors=1"], { booleans: ["cors"] }), /does not take a value/);
});
