import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test from "node:test";
import { credential } from "../packages/core/src/credential.js";

test("background signing isolates MCP stdin and clears canceled output", (t) => {
  const env = { ...process.env };
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.env = env;
  });
  delete process.env.OWS_TOKEN;
  process.env.DISPLAY = ":1";
  const output = Buffer.from("discarded");
  t.mock.method(childProcess, "spawnSync", (file, args, options) => {
    assert.equal(options.stdio[1], "pipe");
    if (process.platform === "linux") {
      assert.equal(file, "/usr/bin/zenity");
      assert.equal(options.stdio[0], "ignore");
      assert.ok(args.includes("--password"));
    } else {
      assert.equal(file, "/usr/bin/osascript");
      assert.match(options.input, /with hidden answer/);
    }
    return { status: 1, stdout: output };
  });
  syncBuiltinESMExports();
  assert.throws(() => credential("launch"), /Canceled/);
  assert.ok(output.every((byte) => byte === 0));
  process.env.OWS_TOKEN = "local";
  assert.equal(credential("launch"), "local");
  assert.equal(credential("signin"), "local");
});
