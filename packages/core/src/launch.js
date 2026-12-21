import { allowExecution, autoToken } from "./auto-sign.js";
import { approvalMethod } from "./approval.js";
import { credential } from "./credential.js";
import {
  payerKey,
  payerName,
  session,
  localDir,
  savePrivate,
} from "./xpmp/session.js";
import {
  digest,
  mintPolicy,
  withReservation,
  reserve,
  release,
  claim,
} from "./xpmp/mint.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { mainnet } from "./xpmp/mainnet.js";
import { PublicKey, VersionedTransaction } from "@solana/web3.js";
import {
  DynamicBondingCurveClient,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
  deriveDbcPoolAddress,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import ows from "@open-wallet-standard/core";
import bs58 from "bs58";
import { verifyImage } from "./metadata.js";
import { launchTerms, config, quote, claimer } from "./xpmp/api.js";
import {
  metadataUrl,
  prepareMetadata,
  registerMetadata,
} from "./xpmp/metadata.js";

import { discover, prepareQuick, checkQuick, postIdOf } from "./xpmp/quick.js";

export async function quickLaunch({
  post,
  candidateId,
  executionId,
  approval,
  submit = false,
  cancel = false,
}) {
  const postId = postIdOf(post);
  if (!candidateId) {
    if (submit || cancel) throw Error("Select a candidate first");
    return discover(postId);
  }
  return launch({
    quick: { postId, candidateId },
    approval,
    executionId,
    submit,
    cancel,
  });
}

const receipts = () => join(localDir(), "launches");
const file = (mint) =>
  join(receipts(), new PublicKey(mint).toBase58() + ".json");
const maxLamports = 50000000;

export async function status({ mint }) {
  if (!existsSync(file(mint))) return { mint, state: "no_local_receipt" };
  const { pool, signature, registrationFailed } = JSON.parse(
    readFileSync(file(mint), "utf8"),
  );
  if (registrationFailed)
    return { mint, pool, signature, state: "registration_failed" };
  if (!signature) return { mint, pool, state: "signing_unknown" };
  let state = "unknown";
  try {
    const rpc = await mainnet();
    const s = (
      await rpc.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      })
    ).value[0];
    if (s?.confirmationStatus === "finalized")
      state = s.err ? "failed" : "finalized";
    else if (s) state = "pending";
  } catch {
    /* Keep the original receipt available during RPC outages. */
  }
  const result = { mint, pool, signature, state };
  if (state === "finalized") result.tokenUrl = `https://xpmp.fun/token/${mint}`;
  return result;
}

export async function build(rpc, payer, mint, input) {
  const client = new DynamicBondingCurveClient(rpc, "confirmed");
  const key = new PublicKey(config);
  const account = await rpc.getAccountInfo(key);
  if (!account?.owner.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID))
    throw Error("Wrong program");
  const kind = await client.state.getPoolConfigWithKind(key);
  const c = kind?.poolConfig;
  if (
    !c ||
    kind.transferHookConfig ||
    c.quoteMint.toBase58() !== quote ||
    c.feeClaimer.toBase58() !== claimer ||
    !c.poolCreationFee.isZero()
  )
    throw Error("Unsupported config");
  const tx = await client.creator.createPool({
    payer,
    poolCreator: payer,
    baseMint: mint,
    config: key,
    name: input.name,
    symbol: input.symbol,
    uri: input.metadataUri,
  });
  if (
    tx.instructions.length !== 1 ||
    !tx.instructions[0].programId.equals(DYNAMIC_BONDING_CURVE_PROGRAM_ID)
  )
    throw Error("Unexpected instruction");
  tx.feePayer = payer;
  tx.recentBlockhash = (await rpc.getLatestBlockhash()).blockhash;
  return tx;
}

export async function launch({
  executionId,
  approval: requested,
  submit = false,
  cancel = false,
  quick,
  name,
  symbol,
  metadataUri,
  imageUri,
  imageBase64,
  description,
}) {
  if (submit && cancel) throw Error("Conflicting actions");
  const input = quick ?? {
    name,
    symbol,
    metadataUri,
    imageUri,
    imageBase64,
    description,
  };
  let payer;
  try {
    payer = payerKey();
  } catch {
    return { state: "wallet_required" };
  }
  const wallet = payer.toBase58();
  return withReservation(wallet, input, async (store) => {
    const active = store.current?.address ? store.current : null;
    if (active && existsSync(file(active.address)))
      return status({ mint: active.address });
    const current =
      active && Date.parse(active.expiresAt) > Date.now() ? active : null;
    if (cancel && !current) return { state: "no_reservation" };
    if (submit && !current) return { state: "preview_required" };
    if (cancel) {
      const token = await session(wallet);
      if (!token) return { state: "login_required", payer: wallet };
      await release(token, current);
      store.clear();
      return { state: "released", mint: current.address };
    }
    const [terms, policy] = await Promise.all([launchTerms(), mintPolicy()]);
    const { policyRevision, ttlSeconds } = policy;
    if (current && current.policyRevision !== policyRevision)
      return {
        state: "policy_changed",
        mint: current.address,
        expiresAt: current.expiresAt,
      };
    const token = await session(wallet);
    if (!token)
      return {
        state: "login_required",
        payer: wallet,
        policyRevision,
        ttlSeconds,
        ...terms,
      };
    const rpc = await mainnet();
    const record =
      current ??
      (quick
        ? await prepareQuick(token, store, quick, policyRevision)
        : await reserve(
            token,
            store,
            await prepareMetadata(input),
            policyRevision,
          ));
    try {
      const { uri, document } = record;
      if (quick) {
        checkQuick(record, quick);
        if (!current && document.image.startsWith("ipfs://"))
          await verifyImage(document.image);
        ({ name, symbol } = document);
      }
      if (
        !uri ||
        !document ||
        document.name !== name ||
        document.symbol !== symbol ||
        (await metadataUrl(document)) !== uri
      )
        throw Error("Missing staged metadata");
      const mint = new PublicKey(record.address);
      if (payer.equals(mint)) throw Error("Mint must be fresh");
      const pool = deriveDbcPoolAddress(
        new PublicKey(quote),
        mint,
        new PublicKey(config),
      ).toBase58();
      const plan = {
        ...quick,
        name,
        symbol,
        metadataUri: uri.replace("https://ipfs.io/ipfs/", "ipfs://"),
        metadata: document,
        network: "solana:mainnet",
        onchainUri: uri,
        ...terms,
        payer: wallet,
        mint: record.address,
        pool,
        policyRevision,
        expiresAt: record.expiresAt,
        maxLamports,
      };
      const approval = digest(plan);
      const method =
        submit &&
        approvalMethod(payer, approval, requested, record.previewDigest);
      if (submit && executionId !== undefined && method !== "auto")
        return { state: "execution_blocked" };
      if (submit && !method) return { state: "approval_required" };
      if (await rpc.getAccountInfo(mint)) throw Error("Mint already used");
      const tx = await build(rpc, payer, mint, {
        name,
        symbol,
        metadataUri: uri,
      });
      const cost = await simulate(rpc, tx, plan.payer);
      if (Date.parse(record.expiresAt) <= Date.now())
        return { state: "reservation_expired" };
      if (!submit) {
        store.save({ ...record, previewDigest: approval, previewCost: cost });
        return { state: "preview", ...plan, estimatedLamports: cost, approval };
      }
      return await submitOnce(rpc, tx, payer, plan, token, record, {
        method,
        executionId,
        requested,
        approval,
        cost,
      });
    } catch (error) {
      if (existsSync(file(record.address)))
        return status({ mint: record.address });
      if (!current) {
        await release(token, record);
        store.clear();
      }
      throw error;
    }
  });
}

async function simulate(rpc, tx, payer) {
  const balance = await rpc.getBalance(new PublicKey(payer));
  const { value } = await rpc.simulateTransaction(
    new VersionedTransaction(tx.compileMessage()),
    {
      accounts: { encoding: "base64", addresses: [payer] },
      commitment: "confirmed",
      sigVerify: false,
    },
  );
  const cost = balance - value.accounts?.[0]?.lamports;
  if (
    value.err ||
    !Number.isSafeInteger(cost) ||
    cost <= 0 ||
    cost > maxLamports
  )
    throw Error("Simulation failed or exceeds limit");
  return cost;
}

async function submitOnce(rpc, tx, payer, plan, token, record, authorization) {
  const { method, executionId, requested, approval, cost } = authorization;
  const { pool, mint } = plan;
  if (
    digest(plan) !== approval ||
    approvalMethod(payer, approval, requested, record.previewDigest) !==
      method ||
    mint !== record.address ||
    plan.policyRevision !== record.policyRevision ||
    plan.expiresAt !== record.expiresAt ||
    payer.toBase58() !== plan.payer
  )
    throw Error("Approval mismatch");
  let passphrase;
  if (
    method === "auto" &&
    (!Number.isSafeInteger(record.previewCost) || cost > record.previewCost)
  )
    return { state: "preview_required" };
  if (method === "auto") {
    // Leave time for the one-time Mint claim (15 second HTTP timeout).
    passphrase = autoToken(payer, 20000);
    if (!passphrase) return { state: "authorization_expiring" };
  } else if (method === "prompt") {
    const message = [
      "Approve one XPMP Solana mainnet launch?",
      "Payer: " + plan.payer,
      "Mint: " + mint,
      "Estimated SOL: " + (cost / 1e9).toFixed(9),
      "Preview: " + approval,
      "Enter the OWS passphrase to sign and submit.",
    ].join("\n");
    try {
      passphrase = credential("launch", message);
    } catch {
      return { state: "approval_not_confirmed" };
    }
  } else {
    passphrase = credential("launch");
  }
  if (
    approvalMethod(payer, approval, requested, record.previewDigest) !== method
  )
    return { state: "approval_required" };
  if (Date.parse(record.expiresAt) <= Date.now())
    throw Error("Expired reservation");
  if (method === "auto" && !allowExecution(payer, executionId, cost))
    return { state: "execution_blocked" };
  mkdirSync(receipts(), { recursive: true, mode: 0o700 });
  writeFileSync(file(mint), JSON.stringify({ pool, plan }), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  const unsigned = tx
    .serialize({ requireAllSignatures: false })
    .toString("hex");
  const signer = await claim(token, record);
  try {
    tx.partialSign(signer);
  } finally {
    signer.secretKey.fill(0);
  }
  if (
    method === "auto" &&
    (!allowExecution(payer, executionId) ||
      autoToken(payer) !== passphrase ||
      approvalMethod(payer, approval, requested, record.previewDigest) !==
        method)
  )
    throw Error("Authorization no longer active");
  const { signature: payerSignature } = ows.signTransaction(
    payerName(),
    "solana",
    unsigned,
    passphrase,
    0,
    process.env.OWS_VAULT,
  );
  tx.addSignature(payer, Buffer.from(payerSignature, "hex"));
  const raw = tx.serialize();
  const signature = bs58.encode(tx.signature);
  const receipt = { mint: plan.mint, pool, signature };
  const temp = file(mint) + ".signed";
  writeFileSync(
    temp,
    JSON.stringify({ ...receipt, plan, raw: raw.toString("base64") }),
    { flag: "wx", mode: 0o600, flush: true },
  );
  renameSync(temp, file(mint));
  try {
    await registerMetadata(token, plan, signature, tx.recentBlockhash);
  } catch {
    savePrivate(file(mint), {
      ...receipt,
      plan,
      raw: raw.toString("base64"),
      registrationFailed: true,
    });
    return { ...receipt, state: "registration_failed" };
  }
  try {
    const sent = await rpc.sendRawTransaction(raw, {
      maxRetries: 0,
      preflightCommitment: "confirmed",
    });
    if (sent === signature) return { ...receipt, state: "submitted" };
  } catch {
    /* A timeout cannot establish whether the node received the transaction. */
  }
  return { ...receipt, state: "unknown" };
}
