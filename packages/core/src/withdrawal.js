import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  PublicKey,
  SystemProgram,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";
import ows from "@open-wallet-standard/core";
import bs58 from "bs58";
import { confirmLocal } from "./auto-execute.js";
import { timedSigningActive } from "./approval.js";
import { autoStatus, autoToken, withdrawalSession } from "./auto-sign.js";
import {
  configuredPayer,
  localDir,
  payerName,
  savePrivate,
} from "./xpmp/session.js";
import { mainnet } from "./xpmp/mainnet.js";

const sol = (amount) => (amount / 1e9).toFixed(9) + " SOL";
const file = (payer) => join(localDir(), `withdrawal-${payer}.json`);
const receiptFile = (signature) =>
  join(localDir(), `transfer-${signature}.json`);
function destination(payer, address) {
  const key = new PublicKey(address);
  if (
    key.toBase58() !== address ||
    !PublicKey.isOnCurve(key) ||
    key.equals(payer) ||
    key.equals(PublicKey.default)
  )
    throw Error("Invalid destination");
  return key;
}
function binding(payer) {
  try {
    const record = JSON.parse(readFileSync(file(payer), "utf8"));
    destination(payer, record.address);
    return record;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function currentWithdrawal(payer) {
  const policy = withdrawalSession(payer);
  if (!policy || !timedSigningActive(payer)) return null;
  const saved = binding(payer);
  if (
    saved?.bindingId !== policy.bindingId ||
    saved.address !== policy.address
  ) {
    withdrawalSession(payer, null);
    return null;
  }
  return policy;
}

export function withdrawalStatus(payer) {
  try {
    const saved = binding(payer);
    const policy = currentWithdrawal(payer);
    return {
      state: policy ? "enabled" : saved ? "bound" : "unbound",
      payer: payer.toBase58(),
      address: saved?.address ?? null,
      ...(policy && {
        minimumLamports: policy.minimumLamports,
        reserveLamports: policy.reserveLamports,
        maxLamports: policy.maxLamports,
        expiresAt: autoStatus(payer).expiresAt,
      }),
    };
  } catch {
    return { state: "configuration_error" };
  }
}

function systemWallet(info) {
  return (
    !info ||
    (!info.executable &&
      info.owner.equals(SystemProgram.programId) &&
      info.data.length === 0)
  );
}

export async function walletWithdrawal({
  action,
  address,
  minimumLamports = 1,
  reserveLamports = 0,
  maxLamports = null,
}) {
  const payer = configuredPayer();
  if (!payer) return { state: "wallet_required" };
  try {
    if (action === "disable") withdrawalSession(payer, null);
    if (action === "unbind") {
      withdrawalSession(payer, null);
      rmSync(file(payer), { force: true });
    }
    if (action === "bind") {
      let to;
      try {
        to = destination(payer, address);
      } catch {
        return { state: "invalid_destination" };
      }
      const rpc = await mainnet();
      if (!systemWallet(await rpc.getAccountInfo(to)))
        return { state: "invalid_destination" };
      if (
        !confirmLocal(
          `Bind a Solana mainnet wallet for XPMP earnings?\nPayer: ${payer}\nDestination: ${address}\nAutomatic withdrawals will be off.`,
          "Bind",
        )
      )
        return { state: "not_confirmed" };
      savePrivate(file(payer), { address, bindingId: randomUUID() });
      withdrawalSession(payer, null);
    }
    if (action === "enable") {
      const saved = binding(payer);
      if (!saved) return { state: "binding_required" };
      if (!timedSigningActive(payer)) return { state: "auto_sign_required" };
      const expiry = autoStatus(payer).expiresAt;
      if (
        !confirmLocal(
          [
            "Automatically forward NEW finalized XPMP creator fee claims on Solana mainnet?",
            `Payer: ${payer}`,
            `Destination: ${saved.address}`,
            `Minimum transfer: ${sol(minimumLamports)}`,
            `Keep at least: ${sol(reserveLamports)}`,
            `Per claim: ${maxLamports === null ? "all net proceeds less transfer fee" : sol(maxLamports) + " maximum"}`,
            `Until ${expiry}. No cumulative limit. Transfers are irreversible.`,
          ].join("\n"),
        )
      )
        return { state: "not_confirmed" };
      if (
        !timedSigningActive(payer) ||
        binding(payer)?.bindingId !== saved.bindingId
      )
        return { state: "configuration_changed" };
      withdrawalSession(payer, {
        address: saved.address,
        bindingId: saved.bindingId,
        authorizationId: randomUUID(),
        minimumLamports,
        reserveLamports,
        maxLamports,
      });
    }
    return withdrawalStatus(payer);
  } catch {
    return { state: "configuration_error" };
  }
}

// Only a freshly finalized claim inside the submit path may reach this function.
// No MCP input can supply a transfer amount or override its destination.
export async function forwardEarnings(rpc, payer, policy, claim) {
  if (
    claim.state !== "finalized" ||
    claim.payer !== payer.toBase58() ||
    !Number.isSafeInteger(claim.netLamports) ||
    claim.netLamports <= 0 ||
    !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(claim.signature)
  )
    return { state: "unverified_claim" };
  const receiptPath = receiptFile(claim.signature);
  const address = policy.address;
  let receipt;
  try {
    if (!policy || currentWithdrawal(payer) !== policy)
      return { state: "authorization_changed" };
    const to = destination(payer, address);
    const [info, balance, { blockhash }] = await Promise.all([
      rpc.getAccountInfo(to),
      rpc.getBalance(payer),
      rpc.getLatestBlockhash(),
    ]);
    if (!systemWallet(info) || !Number.isSafeInteger(balance))
      return { state: "invalid_destination_or_balance" };
    const build = (lamports) =>
      new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
        SystemProgram.transfer({ fromPubkey: payer, toPubkey: to, lamports }),
      );
    const fee = (await rpc.getFeeForMessage(build(1).compileMessage())).value;
    if (!Number.isSafeInteger(fee) || fee < 0)
      return { state: "fee_unavailable" };
    const lamports = Math.min(
      claim.netLamports - fee,
      balance - policy.reserveLamports - fee,
      policy.maxLamports ?? Infinity,
    );
    if (lamports < policy.minimumLamports)
      return { state: "below_threshold", address };
    const tx = build(lamports);
    const { value } = await rpc.simulateTransaction(
      new VersionedTransaction(tx.compileMessage()),
      {
        sigVerify: false,
        commitment: "confirmed",
        accounts: {
          encoding: "base64",
          addresses: [payer.toBase58(), address],
        },
      },
    );
    if (
      value.err ||
      value.accounts?.[0]?.lamports !== balance - lamports - fee ||
      value.accounts?.[1]?.lamports !== (info?.lamports ?? 0) + lamports
    )
      return { state: "simulation_failed", address };
    const token = autoToken(payer);
    if (!token || currentWithdrawal(payer) !== policy)
      return { state: "authorization_changed" };
    const unsigned = tx
      .serialize({ requireAllSignatures: false })
      .toString("hex");
    const signed = ows.signTransaction(
      payerName(),
      "solana",
      unsigned,
      token,
      0,
      process.env.OWS_VAULT,
    );
    tx.addSignature(payer, Buffer.from(signed.signature, "hex"));
    const raw = tx.serialize();
    const transfer = {
      address,
      lamports,
      feeLamports: fee,
      signature: bs58.encode(tx.signature),
    };
    writeFileSync(receiptPath, JSON.stringify(transfer), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    receipt = transfer;
    const sent = await rpc.sendRawTransaction(raw, {
      maxRetries: 0,
      preflightCommitment: "confirmed",
    });
    return {
      ...receipt,
      state: sent === receipt.signature ? "submitted" : "unknown",
    };
  } catch (error) {
    if (receipt) return { ...receipt, state: "unknown" };
    return {
      state:
        error.code === "EEXIST" ? "already_attempted" : "withdrawal_failed",
      address,
    };
  }
}

export async function transferStatus(rpc, claimSignature) {
  let receipt;
  try {
    if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(claimSignature)) return;
    receipt = JSON.parse(readFileSync(receiptFile(claimSignature), "utf8"));
    const tx = await rpc.getTransaction(receipt.signature, {
      commitment: "finalized",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta) return { ...receipt, state: "unconfirmed" };
    if (tx.meta.err) return { ...receipt, state: "failed" };
    const index = tx.transaction.message.staticAccountKeys.findIndex(
      (k) => k.toBase58() === receipt.address,
    );
    const credited =
      index > 0 &&
      tx.transaction.signatures[0] === receipt.signature &&
      tx.meta.postBalances[index] - tx.meta.preBalances[index] ===
        receipt.lamports;
    return { ...receipt, state: credited ? "finalized" : "unverified" };
  } catch (error) {
    if (error.code !== "ENOENT") return { ...receipt, state: "unknown" };
  }
}
