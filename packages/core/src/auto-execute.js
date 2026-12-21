import { spawnSync } from "node:child_process";
import { autoStatus, setExecution } from "./auto-sign.js";
import { timedSigningActive } from "./approval.js";
import { configuredPayer } from "./xpmp/session.js";

export function confirmLocal(message, button = "Enable") {
  const options = { stdio: "ignore", timeout: 45000 };
  if (process.platform === "darwin") {
    return (
      spawnSync(
        "/usr/bin/osascript",
        [
          "-e",
          `on run argv
      display dialog (item 1 of argv) buttons {"Cancel", (item 2 of argv)} default button "Cancel" cancel button "Cancel" with icon caution
    end run`,
          message,
          button,
        ],
        options,
      ).status === 0
    );
  }
  return (
    process.platform === "linux" &&
    spawnSync(
      "/usr/bin/zenity",
      [
        "--question",
        "--default-cancel",
        "--no-markup",
        "--ok-label=" + button,
        "--text=" + message,
      ],
      options,
    ).status === 0
  );
}

export function walletAutoExecute({
  action,
  maxLaunchLamports = 50000000,
  totalLaunchLamports = null,
  maxLaunches = null,
}) {
  const payer = configuredPayer();
  if (!payer) return { state: "wallet_required" };
  const before = autoStatus(payer);
  if (action === "disable") setExecution(payer, null);
  if (action === "enable") {
    if (!timedSigningActive(payer)) return { state: "auto_sign_required" };
    if (
      !confirmLocal(
        [
          "Enable XPMP execution without a second confirmation?",
          `Solana mainnet payer: ${payer}`,
          `Until ${before.expiresAt}`,
          "Explicit launch and creator fee claim commands can sign immediately.",
          `Simulated launch limit: ${maxLaunchLamports} lamports each`,
          `Remaining launch budget resets to ${totalLaunchLamports ?? "unlimited"} lamports`,
          `Launch attempts: ${maxLaunches ?? "unlimited"}`,
          "Claims require positive estimated net proceeds. Network fees apply.",
        ].join("\n"),
      )
    )
      return { state: "not_confirmed" };
    if (
      !timedSigningActive(payer) ||
      !setExecution(payer, {
        maxLaunchLamports,
        remainingLamports: totalLaunchLamports,
        remainingLaunches: maxLaunches,
      })
    )
      return { state: "auto_sign_required" };
  }
  const status = autoStatus(payer);
  return {
    ...status,
    state:
      status.autoExecute && timedSigningActive(payer) ? "enabled" : "disabled",
    autoSign: status.state,
  };
}
