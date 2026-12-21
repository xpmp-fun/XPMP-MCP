import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createWallet,
  getWallet,
  listWallets,
} from "@open-wallet-standard/core";

function promptPassphrase() {
  const dialog = spawnSync("/usr/bin/osascript", ["-"], {
    input: `set firstEntry to text returned of (display dialog "XPMP: enter a new OWS wallet passphrase (at least 8 characters)" default answer "" with hidden answer)
set secondEntry to text returned of (display dialog "XPMP: repeat the passphrase" default answer "" with hidden answer)
considering case
  if firstEntry is not secondEntry then error number -128
end considering
return firstEntry`,
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (dialog.status !== 0) throw Error("Canceled");
  const secret = dialog.stdout.toString("utf8").replace(/\n$/, "");
  dialog.stdout.fill(0);
  return secret;
}

export function wallets(action, names, vault, prompt = promptPassphrase) {
  if (
    !["create", "check"].includes(action) ||
    !isAbsolute(vault) ||
    !names.length ||
    names.length > 2 ||
    names.some((n) => !/^[a-z][a-z0-9-]{0,47}$/.test(n)) ||
    new Set(names).size !== names.length
  )
    throw Error("Invalid arguments");
  const existing = listWallets(vault);
  if (action === "create") {
    if (existing.some((w) => names.includes(w.name) || names.includes(w.id)))
      throw Error("Name in use");
    const secret = prompt();
    if (Array.from(secret.trim()).length < 8 || /[\r\n]/.test(secret))
      throw Error("Invalid passphrase");
    for (const name of names) createWallet(name, secret, 24, vault);
  }
  return names.map((name) => {
    const wallet = getWallet(name, vault);
    const sol = wallet.accounts.find((a) => a.chainId.startsWith("solana:"));
    if (!sol || wallet.name !== name) throw Error("Missing wallet");
    return { name, solanaAddress: sol.address };
  });
}

export function runWallet(action, names) {
  if (action === "create" && process.platform !== "darwin") {
    console.error("Wallet creation requires macOS.");
    process.exitCode = 1;
    return;
  }
  process.umask(0o077);
  try {
    console.log(
      JSON.stringify(
        wallets(
          action,
          names,
          process.env.OWS_VAULT || join(homedir(), ".ows"),
        ),
      ),
    );
  } catch (error) {
    console.error(
      error.message === "Name in use"
        ? "Wallet already exists. No wallet was created or replaced."
        : "Wallet operation stopped. Check the wallet name and vault before retrying. Creation requires matching local macOS entries of at least 8 characters.",
    );
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [, , action, ...names] = process.argv;
  runWallet(action, names);
}
