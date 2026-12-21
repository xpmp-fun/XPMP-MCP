import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import ows from "@open-wallet-standard/core";
import { PublicKey } from "@solana/web3.js";

const origin = "https://xpmp.fun";
const cookieName = "__Host-xpmp_session";
export const payerName = () => process.env.OWS_PAYER || "xpmp-payer";
export const localDir = () => join(homedir(), ".xpmp-mcp");
const sessionFile = () => join(localDir(), "session.json");

export function payerKey() {
  const account = ows
    .getWallet(payerName(), process.env.OWS_VAULT)
    .accounts.find((a) => a.chainId.startsWith("solana:"));
  return new PublicKey(account.address);
}

export function credential(login = false) {
  if (process.env.OWS_TOKEN) return process.env.OWS_TOKEN;
  if (process.platform !== "darwin") throw Error("OWS credential required");
  const prompt = login
    ? "Sign in to XPMP only. No transaction."
    : "Sign the approved mainnet launch transaction.";
  const dialog = spawnSync("/usr/bin/osascript", ["-"], {
    input: `return text returned of (display dialog "${prompt} Enter the payer passphrase." default answer "" with hidden answer)`,
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (dialog.status !== 0) throw Error("Canceled");
  const secret = dialog.stdout.toString().replace(/\n$/, "");
  dialog.stdout.fill(0);
  if (!secret) throw Error("Missing credential");
  return secret;
}

export function savePrivate(path, data) {
  mkdirSync(localDir(), { recursive: true, mode: 0o700 });
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(data), {
    flag: "wx",
    mode: 0o600,
    flush: true,
  });
  renameSync(tmp, path);
}

export class ApiError extends Error {}

export async function request(path, body, token) {
  const response = await fetch("https://api.xpmp.fun/api/" + path, {
    method: body ? "POST" : "GET",
    headers: {
      origin,
      "x-xpmp-api-contract": "2",
      ...(body && { "content-type": "application/json" }),
      ...(token && { cookie: `${cookieName}=${token}` }),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    redirect: "error",
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok || (data.status && data.status !== "ok")) {
    const code =
      typeof data.code === "string" &&
      /^(XAUTH|XLAUNCH)_[A-Z0-9_]{1,80}$/.test(data.code)
        ? data.code
        : "XPMP_API_UNAVAILABLE";
    throw new ApiError(code);
  }
  return { data, headers: response.headers };
}

export function signInMessage(challenge, payer) {
  const { wallet, nonce, issuedAt, expiresAt, message } = challenge;
  const now = Date.now();
  if (
    wallet !== payer ||
    !/^[a-f0-9]{48}$/.test(nonce) ||
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    issuedAt > now + 30000 ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > 600000
  )
    throw Error("Invalid login challenge");
  const expected = [
    "xpmp.fun wants you to sign in with your Solana account:",
    payer,
    "",
    "Sign in to XPMP. No transaction or token approval is requested.",
    "",
    `URI: ${origin}`,
    "Version: 1",
    "Chain ID: solana:mainnet",
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expiration Time: ${new Date(expiresAt).toISOString()}`,
  ].join("\n");
  if (message !== expected) throw Error("Unexpected sign-in message");
  return expected;
}

export async function signIn() {
  const wallet = payerKey().toBase58();
  const { data } = await request("auth/challenge", { wallet });
  const message = signInMessage(data, wallet);
  const passphrase = credential(true);
  if (Date.now() >= data.expiresAt) throw Error("Expired challenge");
  const signed = ows.signMessage(
    payerName(),
    "solana",
    message,
    passphrase,
    undefined,
    0,
    process.env.OWS_VAULT,
  );
  const { data: verified, headers } = await request("auth/verify", {
    nonce: data.nonce,
    signature: Buffer.from(signed.signature, "hex").toString("base64"),
  });
  const token = headers
    .getSetCookie()
    .find((s) => s.startsWith(cookieName + "="))
    ?.split(";")[0]
    .slice(cookieName.length + 1);
  if (verified.wallet !== wallet || !token || !/^[a-f0-9]{64}$/.test(token))
    throw Error("Login failed");
  savePrivate(sessionFile(), { wallet, token });
  return wallet;
}

export async function session(wallet) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(sessionFile(), "utf8"));
  } catch {
    return;
  }
  if (saved.wallet !== wallet || !/^[a-f0-9]{64}$/.test(saved.token)) return;
  try {
    const { data } = await request("auth/me", undefined, saved.token);
    if (data.wallet === wallet) return saved.token;
  } catch (error) {
    if (error.message !== "XAUTH_AUTH_REQUIRED") throw error;
  }
}

export async function sessionStatus() {
  const vault = process.env.OWS_VAULT || join(homedir(), ".ows");
  if (!existsSync(join(vault, "wallets"))) return { state: "wallet_required" };
  let wallet;
  try {
    wallet = payerKey().toBase58();
  } catch {
    return { state: "wallet_required" };
  }
  return {
    state: (await session(wallet)) ? "signed_in" : "login_required",
    wallet,
  };
}
