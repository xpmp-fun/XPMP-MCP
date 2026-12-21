import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey } from "@solana/web3.js";
import { stageMetadata } from "./metadata.js";
import { config } from "./api.js";
import { ApiError, localDir, request, savePrivate } from "./session.js";

const prefix = "xlaunch/solana/v2/mint/";
export const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function mintPolicy() {
  const [{ data: settings }, { data: vault }] = await Promise.all([
    request("config/public"),
    request(prefix + "vault"),
  ]);
  const revision = settings.launchPolicyRevision;
  if (
    typeof revision !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(revision) ||
    !settings.web?.dbc?.configs?.includes(config)
  )
    throw new ApiError("XLAUNCH_SOLANA_ISSUANCE_CHANGED");
  if (
    vault.status !== "ok" ||
    !Number.isSafeInteger(vault.ttlSeconds) ||
    vault.ttlSeconds <= 0
  )
    throw new ApiError("XLAUNCH_MINT_NOT_CONFIGURED");
  return { policyRevision: revision, ttlSeconds: vault.ttlSeconds };
}

export function validateReservation(record) {
  const { address, claimToken, reservationId, expiresAt, policyRevision } =
    record;
  if (
    typeof address !== "string" ||
    !address.endsWith("xpmp") ||
    new PublicKey(address).toBase58() !== address ||
    !PublicKey.isOnCurve(address) ||
    !/^[a-f0-9]{32}$/.test(reservationId) ||
    !/^[A-Za-z0-9_-]{20,64}$/.test(claimToken) ||
    !/^[1-9][0-9]{0,18}$/.test(policyRevision) ||
    !Number.isFinite(Date.parse(expiresAt))
  )
    throw Error("Invalid Mint reservation");
}

export async function withReservation(payer, input, fn) {
  const path = join(localDir(), digest({ payer, ...input }) + ".json");
  mkdirSync(localDir(), { recursive: true, mode: 0o700 });
  const lock = path + ".lock";
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code === "EEXIST") return { state: "launch_busy" };
    throw error;
  }
  try {
    const current = existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : null;
    if (current?.address) validateReservation(current);
    return await fn({
      current,
      save: (record) => savePrivate(path, record),
      clear: () => rmSync(path, { force: true }),
    });
  } finally {
    rmSync(lock, { force: true });
  }
}

export async function reserve(token, store, prepared, policyRevision) {
  const { uri, document } = prepared;
  const intentId =
    store.current?.intentId &&
    !store.current.address &&
    store.current.uri === uri &&
    store.current.policyRevision === policyRevision
      ? store.current.intentId
      : randomUUID();
  store.save({ intentId, policyRevision, uri });
  await stageMetadata(token, prepared, intentId);
  const { data } = await request(
    prefix + "reserve",
    { config, policyRevision, intentId, uri },
    token,
  );
  if (data.status !== "ok") throw Error("Invalid reservation response");
  return saveReservation(store, data, { uri, document, policyRevision });
}

export function saveReservation(store, data, fields) {
  const { address, reservationId, claimToken, expiresAt } = data;
  const record = {
    ...fields,
    address,
    reservationId,
    claimToken,
    expiresAt,
  };
  validateReservation(record);
  if (Date.parse(expiresAt) <= Date.now()) throw Error("Expired reservation");
  store.save(record);
  return record;
}

function proof({ reservationId, claimToken, policyRevision }) {
  return { reservationId, claimToken, policyRevision, config };
}

export async function release(token, record) {
  const { data } = await request(prefix + "release", proof(record), token);
  if (data.status !== "ok") throw Error("Release not confirmed");
}

export async function claim(token, record) {
  if (Date.parse(record.expiresAt) <= Date.now())
    throw Error("Expired reservation");
  const { data } = await request(prefix + "claim", proof(record), token);
  if (
    data.status !== "ok" ||
    data.address !== record.address ||
    typeof data.seed !== "string" ||
    !/^[A-Za-z0-9+/]{43}=$/.test(data.seed)
  )
    throw Error("Unexpected Mint claim");
  const seed = Buffer.from(data.seed, "base64");
  delete data.seed;
  try {
    const signer = Keypair.fromSeed(seed);
    if (signer.publicKey.toBase58() !== record.address)
      throw Error("Mint address mismatch");
    return { publicKey: signer.publicKey, secretKey: signer.secretKey };
  } finally {
    seed.fill(0);
  }
}
