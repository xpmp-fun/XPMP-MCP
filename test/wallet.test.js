import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { listWallets } from "@open-wallet-standard/core";
import { wallets } from "../plugins/xpmp-mcp/skills/xpmp-wallet-create/wallet.js";

test("wallet skill preserves existing wallets and returns only public fields", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xpmp-create-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = ["xpmp-payer", "xpmp-mint-001"];
  const cancel = () => {
    throw Error("Canceled");
  };
  assert.throws(() => wallets("create", names, dir, cancel), /Canceled/);
  assert.throws(
    () => wallets("create", ["../test"], dir, () => randomUUID()),
    /Invalid arguments/,
  );
  assert.equal(listWallets(dir).length, 0);
  const secret = randomUUID().slice(0, 8);
  assert.throws(
    () => wallets("create", names, dir, () => secret.slice(1)),
    /Invalid passphrase/,
  );
  assert.equal(listWallets(dir).length, 0);
  assert.throws(
    () => wallets("create", names, dir, () => randomUUID()),
    /Invalid passphrase/,
  );
  assert.equal(listWallets(dir).length, 0);
  const pair = wallets("create", names, dir, () => secret);
  assert.notEqual(pair[0].solanaAddress, pair[1].solanaAddress);
  for (const wallet of pair) {
    assert.deepEqual(Object.keys(wallet), ["name", "solanaAddress"]);
    assert.deepEqual(wallets("check", [wallet.name], dir), [wallet]);
  }
  assert.throws(
    () => wallets("create", ["new-mint", names[0]], dir, cancel),
    /Name in use/,
  );
  assert.equal(listWallets(dir).length, 2);
  assert.deepEqual(wallets("check", names, dir), pair);
});
