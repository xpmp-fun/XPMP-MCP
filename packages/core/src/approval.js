import { PromptCanceled } from "./credential.js";
import { autoStatus, startAutoSign, stopAutoSign } from "./auto-sign.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configuredPayer, localDir, savePrivate } from "./xpmp/session.js";

const modes = ["prompt", "digest"];
const file = (payer) => join(localDir(), `approval-${payer.toBase58()}.json`);

export function approvalMode(payer) {
  try {
    const { mode } = JSON.parse(readFileSync(file(payer), "utf8"));
    if (modes.includes(mode)) return mode;
  } catch (error) {
    if (error.code === "ENOENT") return "prompt";
  }
  return "invalid";
}

export function setApprovalMode(payer, mode) {
  if (!modes.includes(mode)) throw Error("Invalid mode");
  savePrivate(file(payer), { mode });
}

export function walletAutoSign({ action, durationMinutes }) {
  if (action === "disable") {
    try {
      stopAutoSign();
      return { state: "inactive" };
    } catch {
      return { state: "revocation_unconfirmed" };
    }
  }
  const payer = configuredPayer();
  if (!payer) return { state: "wallet_required" };
  if (action === "status") return autoStatus(payer);
  if (
    action !== "enable" ||
    process.env.XPMP_APPROVAL ||
    approvalMode(payer) !== "prompt"
  )
    return { state: "approval_mode_conflict" };
  try {
    return startAutoSign(payer, durationMinutes);
  } catch (error) {
    if (error instanceof PromptCanceled)
      return { state: "authorization_canceled" };
    return { state: "authorization_not_confirmed" };
  }
}

export function timedSigningActive(payer) {
  return (
    !process.env.XPMP_APPROVAL &&
    approvalMode(payer) === "prompt" &&
    autoStatus(payer).state === "active"
  );
}

// The client digest must match the local preview even with a delegated key.
export function approvalMethod(payer, expected, requested, previous) {
  const mode = approvalMode(payer);
  if (
    mode === "invalid" ||
    !expected ||
    (requested !== undefined && requested !== expected)
  )
    return;
  if (process.env.XPMP_APPROVAL)
    return process.env.XPMP_APPROVAL === expected ? "digest" : undefined;
  if (mode !== "digest" && requested === expected && previous === expected)
    return timedSigningActive(payer) ? "auto" : mode;
}
