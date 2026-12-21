import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import {
  DynamicBondingCurveClient,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  deriveDbcPoolAddress,
  deriveDbcTokenVaultAddress,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import ows from "@open-wallet-standard/core";
import bs58 from "bs58";
import { setTimeout as delay } from "node:timers/promises";
import {
  currentWithdrawal,
  forwardEarnings,
  transferStatus,
} from "./withdrawal.js";
import { timedSigningActive } from "./approval.js";
import { allowExecution, autoToken } from "./auto-sign.js";
import { credential } from "./credential.js";
import { claimer, config, quote } from "./xpmp/api.js";
import { mainnet } from "./xpmp/mainnet.js";
import { digest } from "./xpmp/mint.js";
import {
  configuredPayer,
  localDir,
  payerName,
  savePrivate,
} from "./xpmp/session.js";

const configKey = new PublicKey(config);
const sol = new PublicKey(quote);
const poolFor = (mint) => deriveDbcPoolAddress(sol, mint, configKey);
const receiptPath = (payer, mint) =>
  join(localDir(), "earnings", `${payer}-${mint}.json`);

function creatorFees(state, payer, pool) {
  if (
    !state.config.equals(configKey) ||
    !state.creator.equals(payer) ||
    !poolFor(state.baseMint).equals(pool) ||
    !state.baseVault.equals(deriveDbcTokenVaultAddress(pool, state.baseMint)) ||
    !state.quoteVault.equals(deriveDbcTokenVaultAddress(pool, sol))
  )
    throw Error("Unexpected creator pool");
  return {
    mint: state.baseMint.toBase58(),
    pool: pool.toBase58(),
    grossLamports: state.creatorQuoteFee.toString(),
    baseUnits: state.creatorBaseFee.toString(),
  };
}

async function settlement(rpc, receipt) {
  const { signature, payer, mint, pool } = receipt;
  const result = { signature, payer, mint, pool };
  try {
    const [status] = (
      await rpc.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      })
    ).value;
    if (!status) return { ...result, state: "unknown" };
    if (status.confirmationStatus !== "finalized")
      return { ...result, state: "pending" };
    if (status.err) return { ...result, state: "failed" };
    const tx = await rpc.getTransaction(signature, {
      commitment: "finalized",
      maxSupportedTransactionVersion: 0,
    });
    const message = tx?.transaction.message;
    const before = tx?.meta?.preBalances[0];
    const after = tx?.meta?.postBalances[0];
    if (
      !tx?.meta ||
      tx.meta.err ||
      tx.transaction.signatures[0] !== signature ||
      message.staticAccountKeys[0].toBase58() !== payer ||
      !message.staticAccountKeys.some((key) => key.toBase58() === pool) ||
      !Number.isSafeInteger(before) ||
      !Number.isSafeInteger(after)
    )
      return { ...result, state: "settlement_unverified" };
    return {
      ...result,
      state: after > before ? "finalized" : "check_balance",
      netLamports: after - before,
      networkFeeLamports: tx.meta.fee,
    };
  } catch {
    return { ...result, state: "unknown" };
  }
}

async function prepare(rpc, client, payer, mint, expiresAt) {
  const pool = poolFor(mint);
  const poolInfo = await rpc.getAccountInfo(pool);
  if (!poolInfo) return { state: "pool_not_found" };
  if (!poolInfo.owner.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID))
    return { state: "unsupported_pool" };
  const found = await client.state.getPoolWithKind(pool);
  if (!found) return { state: "pool_not_found" };
  const state = found.virtualPool.poolState;
  if (!state.creator.equals(payer)) return { state: "not_creator" };
  if (!state.baseMint.equals(mint) || found.isTransferHookPool)
    return { state: "unsupported_pool" };
  const fees = creatorFees(state, payer, pool);
  if (fees.baseUnits !== "0") return { state: "unsupported_asset", ...fees };
  if (fees.grossLamports === "0") return { state: "nothing_to_claim", ...fees };
  const tx = await client.creator.claimCreatorTradingFee({
    payer,
    creator: payer,
    receiver: payer,
    pool,
    maxBaseAmount: state.creatorBaseFee,
    maxQuoteAmount: state.creatorQuoteFee,
  });
  tx.feePayer = payer;
  const { blockhash } = await rpc.getLatestBlockhash();
  tx.recentBlockhash = blockhash;
  const message = tx.compileMessage();
  // Meteora claim_creator_trading_fee followed by SPL CloseAccount unwraps
  // the temporary WSOL account directly to the configured creator.
  const claims = tx.instructions.filter((ix) =>
    ix.programId.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID),
  );
  const [ix] = claims;
  const close = tx.instructions.at(-1);
  if (
    message.header.numRequiredSignatures !== 1 ||
    claims.length !== 1 ||
    !ix.data
      .subarray(0, 8)
      .equals(Buffer.from([82, 220, 250, 189, 3, 85, 107, 45])) ||
    ix.data.readBigUInt64LE(8) !== 0n ||
    ix.data.readBigUInt64LE(16) !== BigInt(fees.grossLamports) ||
    !ix.keys[1].pubkey.equals(pool) ||
    !ix.keys[8].pubkey.equals(payer) ||
    close.programId.toBase58() !==
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" ||
    !close.data.equals(Buffer.from([9])) ||
    !close.keys[0].pubkey.equals(ix.keys[3].pubkey) ||
    !close.keys[1].pubkey.equals(payer) ||
    !close.keys[2].pubkey.equals(payer)
  )
    throw Error("Unexpected claim instructions");
  const balance = await rpc.getBalance(payer);
  const { value } = await rpc.simulateTransaction(
    new VersionedTransaction(message),
    {
      accounts: { encoding: "base64", addresses: [payer.toBase58()] },
      commitment: "confirmed",
      sigVerify: false,
    },
  );
  const after = value.accounts?.[0]?.lamports;
  const networkFeeLamports = (await rpc.getFeeForMessage(message)).value;
  if (
    value.err ||
    ![balance, after, networkFeeLamports].every(Number.isSafeInteger)
  )
    return { state: "simulation_failed", ...fees };
  const netLamports = after - balance;
  const accountCost =
    BigInt(fees.grossLamports) -
    BigInt(netLamports) -
    BigInt(networkFeeLamports);
  if (accountCost < 0n || networkFeeLamports < 0)
    return { state: "simulation_failed", ...fees };
  const plan = {
    network: "solana:mainnet",
    kind: "dbc_creator_trading_fee",
    payer: payer.toBase58(),
    ...fees,
    networkFeeLamports,
    accountCostLamports: accountCost.toString(),
    netLamports,
    expiresAt,
    instructionsDigest: digest(tx.instructions),
  };
  if (netLamports <= 0) return { state: "cost_exceeds_earnings", ...plan };
  return { tx, plan };
}

async function claim(
  rpc,
  client,
  payer,
  mint,
  action,
  approval,
  path,
  executionId,
) {
  const saved = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8"))
    : null;
  const previewFile = path + ".preview";
  const reviewed = existsSync(previewFile)
    ? JSON.parse(readFileSync(previewFile, "utf8"))
    : null;
  if (saved?.signature) {
    const result = await settlement(rpc, saved);
    if (saved.autoWithdrawal)
      result.withdrawal = (await transferStatus(rpc, saved.signature)) ?? {
        state: "not_sent",
      };
    if (
      action === "status" ||
      !["failed", "finalized"].includes(result.state) ||
      (action === "submit" && reviewed?.afterSignature !== saved.signature)
    )
      return result;
  }
  if (action === "status") return { state: "no_local_receipt" };
  const submitting = action === "submit";
  if (
    submitting &&
    (!approval ||
      reviewed?.approval !== approval ||
      !(Date.parse(reviewed.expiresAt) > Date.now()))
  )
    return { state: "preview_required" };
  const expiresAt = submitting
    ? reviewed.expiresAt
    : new Date(Date.now() + 300000).toISOString();
  const prepared = await prepare(rpc, client, payer, mint, expiresAt);
  if (!prepared.tx) return prepared;
  const { tx, plan } = prepared;
  const policy = currentWithdrawal(payer);
  if (policy) plan.autoWithdrawal = policy;
  const expected = digest(plan);
  if (!submitting) {
    savePrivate(previewFile, {
      approval: expected,
      expiresAt,
      afterSignature: saved?.signature,
    });
    return { state: "preview", ...plan, approval: expected };
  }
  if (expected !== approval) return { state: "preview_required" };
  const delegated = timedSigningActive(payer);
  if (
    (executionId !== undefined && !delegated) ||
    !allowExecution(payer, executionId)
  )
    return { state: "execution_blocked" };
  let secret;
  if (delegated) {
    secret = autoToken(payer);
    if (!secret) return { state: "authorization_expired" };
  } else
    try {
      secret = credential(
        "launch",
        [
          "Claim XPMP creator fees on Solana mainnet?",
          `Mint: ${mint}`,
          `Receiver: ${payer}`,
          `Estimated net: ${plan.netLamports} lamports`,
          `Approval: ${approval}`,
          "Enter the OWS passphrase to sign and submit.",
        ].join("\n"),
      );
    } catch {
      return { state: "approval_not_confirmed" };
    }
  if (
    !(await rpc.isBlockhashValid(tx.recentBlockhash)).value ||
    Date.now() >= Date.parse(expiresAt)
  )
    return { state: "preview_required" };
  if (
    delegated &&
    (!allowExecution(payer, executionId) ||
      !timedSigningActive(payer) ||
      autoToken(payer) !== secret)
  )
    return { state: "authorization_expired" };
  if (currentWithdrawal(payer) !== policy) return { state: "preview_required" };
  const unsigned = tx
    .serialize({ requireAllSignatures: false })
    .toString("hex");
  let raw;
  try {
    const signed = ows.signTransaction(
      payerName(),
      "solana",
      unsigned,
      secret,
      0,
      process.env.OWS_VAULT,
    );
    tx.addSignature(payer, Buffer.from(signed.signature, "hex"));
    raw = tx.serialize();
  } catch {
    return { state: "signing_failed" };
  }
  const receipt = {
    mint: plan.mint,
    payer: plan.payer,
    pool: plan.pool,
    signature: bs58.encode(tx.signature),
    ...(policy && { autoWithdrawal: true }),
  };
  savePrivate(path, receipt);
  try {
    const sent = await rpc.sendRawTransaction(raw, {
      maxRetries: 0,
      preflightCommitment: "confirmed",
    });
    if (sent === receipt.signature) {
      if (!policy) return { ...receipt, state: "submitted" };
      // Never run a transfer from a status query or a replayed submission.
      const deadline = Date.now() + 25000;
      do {
        const settled = await settlement(rpc, receipt);
        if (settled.state === "finalized") {
          const withdrawal = await forwardEarnings(rpc, payer, policy, settled);
          return { ...settled, withdrawal };
        }
        if (
          !["pending", "unknown", "settlement_unverified"].includes(
            settled.state,
          )
        )
          return { ...settled, withdrawal: { state: "not_sent" } };
        await delay(1500);
      } while (Date.now() < deadline);
      return {
        ...receipt,
        state: "submitted",
        withdrawal: { state: "not_sent" },
      };
    }
  } catch {
    /* A timeout does not prove the transaction failed. */
  }
  return { ...receipt, state: "unknown" };
}

export async function claimEarnings({
  action = "list",
  mint,
  approval,
  executionId,
}) {
  const payer = configuredPayer();
  if (!payer) return { state: "wallet_required" };
  const info = {
    payer: payer.toBase58(),
    earningsUrl: `https://xpmp.fun/zh-cn/earn/creator/${payer}`,
  };
  try {
    const rpc = await mainnet();
    const client = new DynamicBondingCurveClient(rpc, "confirmed");
    if (action !== "status") {
      const owner = (await rpc.getAccountInfo(configKey))?.owner;
      if (!owner?.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID))
        return { ...info, state: "unsupported_config" };
      const kind = await client.state.getPoolConfigWithKind(configKey);
      if (
        !kind ||
        kind.transferHookConfig ||
        !kind.poolConfig.quoteMint.equals(sol) ||
        kind.poolConfig.feeClaimer.toBase58() !== claimer
      )
        return { ...info, state: "unsupported_config" };
    }
    if (action === "list") {
      const pools = await client.state.getPoolsByCreator(payer);
      const items = pools
        .filter((row) => row.account.poolState.config.equals(configKey))
        .map((row) => creatorFees(row.account.poolState, payer, row.publicKey));
      return { ...info, state: "earnings", items };
    }
    const key = new PublicKey(mint);
    const path = receiptPath(payer, key);
    mkdirSync(join(localDir(), "earnings"), { recursive: true, mode: 0o700 });
    const lock = path + ".lock";
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code === "EEXIST") return { ...info, state: "claim_busy" };
      throw error;
    }
    try {
      return {
        ...info,
        mint,
        ...(await claim(
          rpc,
          client,
          payer,
          key,
          action,
          approval,
          path,
          executionId,
        )),
      };
    } finally {
      unlinkSync(lock);
    }
  } catch {
    return { ...info, state: "earnings_unavailable" };
  }
}
