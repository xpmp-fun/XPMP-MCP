import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWallet } from "@open-wallet-standard/core";
import { Connection } from "@solana/web3.js";
import { walletPreview } from "../packages/core/src/wallet.js";
import { localDir, savePrivate } from "../packages/core/src/xpmp/session.js";

test("wallet preview separates RPC and session failures and exposes only public data", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "xpmp-preview-"));
  const settings = {
    HOME: home,
    USERPROFILE: home,
    OWS_VAULT: home,
    OWS_PAYER: "payer",
  };
  const env = { ...process.env };
  Object.assign(process.env, settings);
  t.after(() => {
    for (const key of Object.keys(settings)) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    rmSync(home, { recursive: true, force: true });
  });
  assert.equal(localDir(), join(home, ".xpmp-mcp"));
  const info = { name: "payer", network: "solana:mainnet" };
  assert.deepEqual(await walletPreview(), {
    ...info,
    state: "wallet_required",
  });
  assert.equal(existsSync(join(home, "wallets")), false);
  const wallet = createWallet("payer", "test", 12, home).accounts.find((a) =>
    a.chainId.startsWith("solana:"),
  ).address;
  info.approvalMode = "prompt";
  info.withdrawal = { state: "unbound", payer: wallet, address: null };
  info.autoSign = { state: "inactive", wallet };
  let mainnet = true;
  t.mock.method(Connection.prototype, "getGenesisHash", async () =>
    mainnet ? "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" : "other",
  );
  let lamports = 0;
  const getBalance = t.mock.method(
    Connection.prototype,
    "getBalance",
    async (key) => {
      assert.equal(key.toBase58(), wallet);
      return lamports;
    },
  );
  assert.deepEqual(await walletPreview(), {
    ...info,
    wallet,
    state: "login_required",
    balance: { lamports, sol: "0.000000000" },
  });
  savePrivate(join(localDir(), "session.json"), {
    wallet,
    token: "a".repeat(64),
  });
  let online = true;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://api.xpmp.fun/api/auth/me");
    assert.equal(options.method, "GET");
    if (!online) throw Error("offline");
    return Response.json({ wallet });
  });
  lamports = 1000000001;
  assert.deepEqual(await walletPreview(), {
    ...info,
    wallet,
    state: "signed_in",
    balance: { lamports, sol: "1.000000001" },
  });
  online = false;
  assert.deepEqual(await walletPreview(), {
    ...info,
    wallet,
    state: "session_unavailable",
    balance: { lamports, sol: "1.000000001" },
  });
  online = true;
  mainnet = false;
  assert.deepEqual(await walletPreview(), {
    ...info,
    wallet,
    state: "signed_in",
    balance: null,
  });
  assert.equal(getBalance.mock.callCount(), 3);
});
