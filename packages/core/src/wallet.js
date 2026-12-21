import { LAMPORTS_PER_SOL } from "@solana/web3.js";
import { configuredPayer, payerName, session } from "./xpmp/session.js";
import { withdrawalStatus } from "./withdrawal.js";
import { autoStatus } from "./auto-sign.js";
import { approvalMode } from "./approval.js";
import { mainnet } from "./xpmp/mainnet.js";

async function balance(payer) {
  const rpc = await mainnet();
  const lamports = await rpc.getBalance(payer);
  if (!Number.isSafeInteger(lamports) || lamports < 0) return null;
  const whole = Math.floor(lamports / LAMPORTS_PER_SOL);
  const fraction = String(lamports % LAMPORTS_PER_SOL).padStart(9, "0");
  return { lamports, sol: `${whole}.${fraction}` };
}

export async function walletPreview() {
  const payer = configuredPayer();
  const info = { name: payerName(), network: "solana:mainnet" };
  if (!payer) return { ...info, state: "wallet_required" };
  const wallet = payer.toBase58();
  const [state, funds] = await Promise.all([
    session(wallet).then(
      (token) => (token ? "signed_in" : "login_required"),
      () => "session_unavailable",
    ),
    balance(payer).catch(() => null),
  ]);
  return {
    ...info,
    wallet,
    approvalMode: approvalMode(payer),
    autoSign: autoStatus(payer),
    withdrawal: withdrawalStatus(payer),
    state,
    balance: funds,
  };
}
