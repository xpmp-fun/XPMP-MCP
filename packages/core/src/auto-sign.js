import { randomUUID } from "node:crypto";
import ows from "@open-wallet-standard/core";
import { credential } from "./credential.js";
import { payerName } from "./xpmp/session.js";

const mainnet = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
let session;

function dispose(current) {
  clearTimeout(current.timer);
  if (session === current) session = undefined;
  const { vault, keyId, policyId } = current;
  if (ows.listApiKeys(vault).some((key) => key.id === keyId))
    ows.revokeApiKey(keyId, vault);
  ows.deletePolicy(policyId, vault);
}

function cleanup(current) {
  try {
    dispose(current);
  } catch {
    // The in-memory token is dropped even if the vault is offline. OWS enforces expiry.
  }
}

function scheduleExpiry(current) {
  const remaining = current.expires - Date.now();
  if (remaining <= 0) return cleanup(current);
  current.timer = setTimeout(
    () => scheduleExpiry(current),
    Math.min(remaining, 2147483647),
  ).unref();
}

process.once("exit", () => {
  if (session) cleanup(session);
});

function active(payer) {
  if (!session) return;
  if (
    session.expires <= Date.now() ||
    session.wallet !== payer.toBase58() ||
    session.vault !== process.env.OWS_VAULT ||
    !ows.listApiKeys(session.vault).some((key) => key.id === session.keyId)
  ) {
    cleanup(session);
    return;
  }
  return session;
}

export function autoStatus(payer) {
  const current = active(payer);
  if (!current) return { state: "inactive", wallet: payer.toBase58() };
  return {
    state: "active",
    scopes: [
      "launch",
      "claim_earnings",
      ...(current.withdrawal ? ["withdraw_earnings"] : []),
    ],
    autoExecute: current.execution ? { ...current.execution } : null,
    wallet: current.wallet,
    durationMinutes: current.durationMinutes,
    expiresAt: new Date(current.expires).toISOString(),
    remainingSeconds: Math.max(
      0,
      Math.ceil((current.expires - Date.now()) / 1000),
    ),
  };
}

export function withdrawalSession(payer, policy) {
  const current = active(payer);
  if (!current) return null;
  if (policy !== undefined)
    current.withdrawal = policy && Object.freeze({ ...policy });
  return current.withdrawal ?? null;
}

export function setExecution(payer, policy) {
  const current = active(payer);
  if (!current) return false;
  current.execution = policy && { ...policy, executionId: randomUUID() };
  return true;
}

// Charge the simulated launch budget synchronously before claiming the Mint.
// An uncertain attempt must never restore capacity automatically.
export function allowExecution(payer, executionId, launchCost) {
  const policy = active(payer)?.execution;
  if (!policy) return executionId === undefined;
  if (policy.executionId !== executionId) return false;
  if (launchCost === undefined) return true;
  if (
    !Number.isSafeInteger(launchCost) ||
    launchCost <= 0 ||
    launchCost > policy.maxLaunchLamports ||
    policy.remainingLaunches === 0 ||
    (policy.remainingLamports !== null && launchCost > policy.remainingLamports)
  )
    return false;
  if (policy.remainingLaunches !== null) policy.remainingLaunches--;
  if (policy.remainingLamports !== null) policy.remainingLamports -= launchCost;
  return true;
}

export function autoToken(payer, minRemainingMs = 0) {
  const current = active(payer);
  if (current && current.expires - Date.now() > minRemainingMs)
    return current.token;
}

export function stopAutoSign() {
  if (session) dispose(session);
}

export function startAutoSign(payer, durationMinutes, prompt = credential) {
  if (
    !Number.isSafeInteger(durationMinutes) ||
    durationMinutes < 1 ||
    !Number.isFinite(new Date(Date.now() + durationMinutes * 60000).getTime())
  )
    throw Error("Invalid signing duration");
  const vault = process.env.OWS_VAULT;
  const wallet = payer.toBase58();
  const account = ows.getWallet(payerName(), vault);
  if (
    !account.accounts.some((a) => a.chainId === mainnet && a.address === wallet)
  )
    throw Error("Wrong OWS account");
  const secret = prompt(
    "launch",
    [
      `Enable OWS auto-signing for ${durationMinutes} minutes?`,
      `Payer: ${wallet}`,
      "Solana mainnet key. This MCP process can submit multiple XPMP token launches and creator fee claims to this wallet without another password prompt.",
      "No cumulative spending cap. Enter your OWS passphrase to authorize or cancel to decline.",
    ].join("\n"),
  );
  const policyId = "xpmp-auto-" + randomUUID().replaceAll("-", "");
  const expires = Date.now() + durationMinutes * 60000;
  ows.createPolicy(
    JSON.stringify({
      id: policyId,
      name: policyId,
      version: 1,
      created_at: new Date().toISOString(),
      action: "deny",
      rules: [{ type: "allowed_chains", chain_ids: [mainnet] }],
    }),
    vault,
  );
  let key;
  try {
    key = ows.createApiKey(
      policyId,
      [account.id],
      [policyId],
      secret,
      new Date(expires).toISOString(),
      vault,
    );
  } catch (error) {
    ows.deletePolicy(policyId, vault);
    // OWS 1.4.5 uses GenericFailure for unrelated errors too.
    if (
      error.code === "GenericFailure" &&
      error.message === "decryption failed: aead::Error"
    )
      return {
        state: "invalid_passphrase",
        message:
          "OWS could not unlock the wallet. Check the wallet password and try again in the local dialog.",
      };
    throw Error("OWS delegation failed");
  }
  const current = {
    wallet,
    vault,
    policyId,
    expires,
    durationMinutes,
    keyId: key.id,
    token: key.token,
  };
  try {
    stopAutoSign();
  } catch (error) {
    cleanup(current);
    throw error;
  }
  session = current;
  scheduleExpiry(current);
  return autoStatus(payer);
}
