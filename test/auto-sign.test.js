import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ows from "@open-wallet-standard/core";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  setExecution,
  allowExecution,
  autoStatus,
  autoToken,
  startAutoSign,
  stopAutoSign,
} from "../packages/core/src/auto-sign.js";
import {
  approvalMethod,
  walletAutoSign,
} from "../packages/core/src/approval.js";
import { payerKey } from "../packages/core/src/xpmp/session.js";

test("timed OWS delegation signs offline, replaces, expires and revokes keys", (t) => {
  const home = mkdtempSync(join(tmpdir(), "xpmp-auto-"));
  const original = { ...process.env };
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    OWS_VAULT: home,
    OWS_PAYER: "payer",
    XPMP_APPROVAL: "",
  });
  t.after(() => {
    stopAutoSign();
    for (const k of Object.keys(process.env))
      if (!(k in original)) delete process.env[k];
    Object.assign(process.env, original);
    rmSync(home, { recursive: true, force: true });
  });
  const prompt = () => "offline-test";
  ows.createWallet("payer", prompt(), 12, home);
  const payer = payerKey();
  for (const duration of [0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER])
    assert.throws(
      () => startAutoSign(payer, duration, prompt),
      /Invalid signing duration/,
    );
  assert.equal(ows.listApiKeys(home).length, 0);
  const status = startAutoSign(payer, 120, prompt);
  assert.equal(status.state, "active");
  assert.ok(status.remainingSeconds > 7190 && status.remainingSeconds <= 7200);
  assert.equal(status.autoExecute, null);
  setExecution(payer, {
    maxLaunchLamports: 20,
    remainingLaunches: 3,
    remainingLamports: 30,
  });
  const { executionId } = autoStatus(payer).autoExecute;
  assert.equal(allowExecution(payer, undefined, 10), false);
  assert.equal(allowExecution(payer, executionId, 21), false);
  assert.equal(allowExecution(payer, executionId, 20), true);
  assert.equal(allowExecution(payer, executionId, 11), false);
  assert.equal(allowExecution(payer, executionId, 10), true);
  assert.equal(autoStatus(payer).autoExecute.remainingLamports, 0);
  const token = autoToken(payer);
  assert.ok(token && !JSON.stringify(status).includes(token));
  const digest = "a".repeat(64);
  assert.equal(approvalMethod(payer, digest, digest, digest), "auto");
  assert.equal(approvalMethod(payer, digest, undefined, digest), undefined);
  assert.equal(approvalMethod(payer, digest, digest, "old"), undefined);
  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: PublicKey.default.toBase58(),
  }).add(
    SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 0 }),
  );
  const unsigned = tx
    .serialize({ requireAllSignatures: false })
    .toString("hex");
  const { signature } = ows.signTransaction(
    "payer",
    "solana",
    unsigned,
    token,
    0,
    home,
  );
  tx.addSignature(payer, Buffer.from(signature, "hex"));
  assert.ok(tx.verifySignatures());
  assert.throws(() =>
    ows.signMessage("payer", "ethereum", "offline", token, undefined, 0, home),
  );
  assert.throws(() =>
    startAutoSign(payer, 5, () => {
      throw Error("Canceled");
    }),
  );
  assert.equal(autoStatus(payer).durationMinutes, 120);
  const updated = startAutoSign(payer, 5, prompt);
  assert.equal(updated.durationMinutes, 5);
  assert.equal(updated.autoExecute, null);
  assert.equal(allowExecution(payer, executionId), false);
  assert.equal(ows.listApiKeys(home).length, 1);
  assert.throws(() =>
    ows.signTransaction("payer", "solana", unsigned, token, 0, home),
  );
  const now = t.mock.method(Date, "now", () => Date.parse(updated.expiresAt));
  assert.equal(autoStatus(payer).state, "inactive");
  now.mock.restore();
  assert.equal(ows.listApiKeys(home).length, 0);
  startAutoSign(payer, 1, prompt);
  assert.equal(walletAutoSign({ action: "disable" }).state, "inactive");
  assert.equal(walletAutoSign({ action: "status" }).state, "inactive");
  assert.equal(ows.listApiKeys(home).length, 0);
  assert.equal(ows.listPolicies(home).length, 0);
});
