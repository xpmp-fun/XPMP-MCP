import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";
import ows from "@open-wallet-standard/core";
import {
  DynamicBondingCurveClient,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  deriveDbcPoolAddress,
  deriveDbcTokenVaultAddress,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  walletAutoSign,
  approvalMethod,
} from "../packages/core/src/approval.js";
import { walletAutoExecute } from "../packages/core/src/auto-execute.js";
import { stopAutoSign } from "../packages/core/src/auto-sign.js";
import bs58 from "bs58";
import { walletWithdrawal } from "../packages/core/src/withdrawal.js";
import { claimEarnings } from "../packages/core/src/earnings.js";
import { config, claimer, quote } from "../packages/core/src/xpmp/api.js";
import { payerKey } from "../packages/core/src/xpmp/session.js";

test("creator earnings verify ownership, preview net, sign locally and settle once", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "xpmp-earn-"));
  const orig = { ...process.env };
  Object.assign(process.env, {
    HOME: home,
    USERPROFILE: home,
    OWS_PAYER: "payer",
    OWS_VAULT: home,
    DISPLAY: ":1",
    OWS_TOKEN: "unused",
    XPMP_APPROVAL: "",
    SOLANA_RPC_URL: "https://rpc.invalid",
  });
  t.after(() => {
    stopAutoSign();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const k of Object.keys(process.env))
      if (!(k in orig)) delete process.env[k];
    Object.assign(process.env, orig);
    rmSync(home, { recursive: true, force: true });
  });
  assert.equal((await claimEarnings({})).state, "wallet_required");
  ows.createWallet("payer", "offline-test", 12, home);
  const payer = payerKey(),
    baseMint = Keypair.generate().publicKey,
    mint = baseMint.toBase58(),
    quoteMint = new PublicKey(quote),
    configKey = new PublicKey(config);
  const pool = deriveDbcPoolAddress(quoteMint, baseMint, configKey);
  const amount = (n) => ({
    toString: () => String(n),
    toArrayLike: (T) => {
      const b = T.alloc(8);
      b.writeBigUInt64LE(BigInt(n));
      return b;
    },
  });
  const poolState = {
    creator: payer,
    baseMint,
    config: configKey,
    baseVault: deriveDbcTokenVaultAddress(pool, baseMint),
    quoteVault: deriveDbcTokenVaultAddress(pool, quoteMint),
    creatorBaseFee: amount(0),
    creatorQuoteFee: amount(0),
  };
  const rpc = Connection.prototype;
  const state = Object.getPrototypeOf(
    new DynamicBondingCurveClient(
      new Connection("https://rpc.invalid"),
      "confirmed",
    ).state,
  );
  const poolConfig = {
    quoteMint,
    feeClaimer: new PublicKey(claimer),
    tokenType: 0,
    quoteTokenFlag: 0,
  };
  t.mock.method(state, "getPoolConfigWithKind", async () => ({ poolConfig }));
  t.mock.method(state, "getPoolConfig", async () => poolConfig);
  t.mock.method(state, "getPoolsByCreator", async () => [
    { account: { poolState }, publicKey: pool },
  ]);
  t.mock.method(state, "getPoolWithKind", async () => ({
    virtualPool: { poolState },
    isTransferHookPool: false,
  }));
  t.mock.method(
    rpc,
    "getGenesisHash",
    async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  );
  t.mock.method(rpc, "getAccountInfo", async (key) =>
    key.equals(pool) || key.equals(configKey)
      ? { owner: DYNAMIC_BONDING_CURVE_PROGRAM_ID }
      : null,
  );
  t.mock.method(rpc, "getMinimumBalanceForRentExemption", async () => 2039280);
  t.mock.method(rpc, "getBalance", async () => 10000000);
  t.mock.method(rpc, "getFeeForMessage", async () => ({ value: 5000 }));
  t.mock.method(rpc, "getLatestBlockhash", async () => ({
    blockhash: Keypair.generate().publicKey.toBase58(),
    lastValidBlockHeight: 100,
  }));
  let revoke = false;
  t.mock.method(rpc, "isBlockhashValid", async () => {
    if (revoke) walletAutoSign({ action: "disable" });
    return { value: true };
  });
  let net = -5000;
  const simulate = t.mock.method(rpc, "simulateTransaction", async () => ({
    value: { err: null, accounts: [{ lamports: 10000000 + net }] },
  }));
  const prompt = t.mock.method(childProcess, "spawnSync", () => ({
    status: 0,
    stdout: Buffer.from("offline-test"),
  }));
  syncBuiltinESMExports();
  let tx;
  const send = t.mock.method(rpc, "sendRawTransaction", async (raw) => {
    tx = Transaction.from(raw);
    throw Error("timeout");
  });
  const call = (action, approval) => claimEarnings({ action, mint, approval });
  assert.equal((await claimEarnings({})).items[0].mint, mint);
  assert.equal((await call("preview")).state, "nothing_to_claim");
  poolState.creator = baseMint;
  assert.equal((await call("preview")).state, "not_creator");
  poolState.creator = payer;
  poolState.creatorQuoteFee = amount(5000000);
  assert.equal((await call("preview")).state, "cost_exceeds_earnings");
  net = 2955720;
  const preview = await call("preview");
  assert.equal(preview.state, "preview");
  assert.equal(preview.accountCostLamports, "2039280");
  assert.equal(
    (await call("submit", "0".repeat(64))).state,
    "preview_required",
  );
  net--;
  assert.equal(
    (await call("submit", preview.approval)).state,
    "preview_required",
  );
  net++;
  assert.equal(prompt.mock.callCount(), 0);
  const result = await call("submit", preview.approval);
  assert.equal(result.state, "unknown");
  assert.ok(tx.verifySignatures());
  assert.ok(tx.feePayer.equals(payer));
  assert.equal(prompt.mock.callCount(), 1);
  let status = null;
  t.mock.method(rpc, "getSignatureStatuses", async () => ({ value: [status] }));
  assert.equal((await call("submit", preview.approval)).state, "unknown");
  assert.equal((await call("preview")).state, "unknown");
  status = { confirmationStatus: "confirmed", err: null };
  assert.equal((await call("status")).state, "pending");
  status.confirmationStatus = "finalized";
  const getTx = t.mock.method(rpc, "getTransaction", async () => ({
    transaction: {
      message: tx.compileMessage(),
      signatures: [result.signature],
    },
    meta: {
      err: null,
      preBalances: [10000000],
      postBalances: [10000000 + net],
      fee: 5000,
    },
  }));
  const receipt = await call("status");
  assert.equal(receipt.state, "finalized");
  assert.equal(receipt.netLamports, net);
  assert.equal((await call("submit", preview.approval)).state, "finalized");
  assert.equal(send.mock.callCount(), 1);

  const enable = () =>
    walletAutoSign({ action: "enable", durationMinutes: 120 });
  const session = enable();
  assert.deepEqual(session.scopes, ["launch", "claim_earnings"]);
  const next = await call("preview");
  assert.equal(next.state, "preview");
  assert.equal(
    (await call("submit", "0".repeat(64))).state,
    "preview_required",
  );
  revoke = true;
  assert.equal(
    (await call("submit", next.approval)).state,
    "authorization_expired",
  );
  assert.equal(send.mock.callCount(), 1);
  revoke = false;
  const replacement = enable();
  assert.equal(walletAutoExecute({ action: "status" }).state, "disabled");
  const mode = walletAutoExecute({ action: "enable", maxLaunches: 1 });
  assert.equal(mode.state, "enabled");
  assert.equal(mode.expiresAt, replacement.expiresAt);
  assert.equal(
    (await call("submit", next.approval)).state,
    "execution_blocked",
  );
  const digest = "a".repeat(64);
  assert.equal(approvalMethod(payer, digest, digest, digest), "auto");
  const prompts = prompt.mock.callCount();
  const claimed = await claimEarnings({
    action: "submit",
    mint,
    approval: next.approval,
    executionId: mode.autoExecute.executionId,
  });
  assert.equal(claimed.state, "unknown");
  assert.equal(send.mock.callCount(), 2);
  assert.ok(tx.verifySignatures());
  assert.equal(prompt.mock.callCount(), prompts);
  assert.equal(
    walletAutoSign({ action: "status" }).expiresAt,
    replacement.expiresAt,
  );
  assert.equal(
    walletAutoExecute({ action: "status" }).autoExecute.remainingLaunches,
    1,
  );
  assert.equal(walletAutoExecute({ action: "disable" }).state, "disabled");
  assert.equal(approvalMethod(payer, digest, digest, digest), "auto");
  const address = Keypair.generate().publicKey.toBase58();
  const configure = (action, extra = {}) =>
    walletWithdrawal({ action, ...extra });
  assert.equal((await configure("enable")).state, "binding_required");
  assert.equal(
    (await configure("bind", { address: payer.toBase58() })).state,
    "invalid_destination",
  );
  assert.equal((await configure("bind", { address })).state, "bound");
  const limits = {
    minimumLamports: 1000000,
    reserveLamports: 7000000,
    maxLamports: 2000000,
  };
  assert.equal((await configure("enable", limits)).state, "enabled");
  const transfers = new Map();
  transfers.set(claimed.signature, tx);
  getTx.mock.mockImplementation(async (signature) => {
    const message = transfers.get(signature).compileMessage();
    const transfer = message.staticAccountKeys[1].toBase58() === address;
    return {
      transaction: { message, signatures: [signature] },
      meta: {
        err: null,
        preBalances: [10000000, 0],
        postBalances: transfer ? [7995000, 2000000] : [10000000 + net, 0],
        fee: 5000,
      },
    };
  });
  simulate.mock.mockImplementation(async (_, opts) => ({
    value: {
      err: null,
      accounts:
        opts.accounts.addresses.length === 2
          ? [{ lamports: 7995000 }, { lamports: 2000000 }]
          : [{ lamports: 10000000 + net }],
    },
  }));
  send.mock.mockImplementation(async (raw) => {
    const signed = Transaction.from(raw);
    assert.ok(signed.verifySignatures());
    const signature = bs58.encode(signed.signature);
    transfers.set(signature, signed);
    return signature;
  });
  const old = await call("preview");
  assert.equal(old.autoWithdrawal.address, address);
  assert.equal((await configure("disable")).state, "bound");
  assert.equal((await call("submit", old.approval)).state, "preview_required");
  await configure("enable", limits);
  const fresh = await call("preview");
  const payout = await call("submit", fresh.approval);
  assert.equal(payout.state, "finalized");
  assert.equal(payout.withdrawal.state, "submitted");
  assert.equal(payout.withdrawal.address, address);
  assert.equal(payout.withdrawal.lamports, 2000000);
  assert.equal((await call("status")).withdrawal.state, "finalized");
  assert.equal(
    (await call("submit", fresh.approval)).withdrawal.state,
    "finalized",
  );
  assert.equal(send.mock.callCount(), 4);
  await configure("enable", { reserveLamports: 9999999 });
  const low = await call("preview");
  assert.equal(
    (await call("submit", low.approval)).withdrawal.state,
    "below_threshold",
  );
  assert.equal(send.mock.callCount(), 5);
  walletAutoSign({ action: "disable" });
  assert.equal((await configure("status")).state, "bound");
  assert.equal((await configure("enable")).state, "auto_sign_required");
  assert.equal((await configure("unbind")).state, "unbound");
  assert.equal(approvalMethod(payer, digest, digest, digest), "prompt");
});
