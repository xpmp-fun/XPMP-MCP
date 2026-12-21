#!/usr/bin/env node
import { execFileSync, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const home = homedir();
const root = join(home, ".xpmp-mcp");
const runtime = join(root, "runtime");
const installed = join(runtime, "node_modules", "xpmp-mcp");
const server = join(installed, "apps/mcp/server.js");
const skills = join(installed, "plugins/xpmp-mcp/skills");

function linkSkills(directory) {
  mkdirSync(directory, { recursive: true });
  for (const name of readdirSync(skills)) {
    const target = join(skills, name);
    const link = join(directory, name);
    try {
      symlinkSync(target, link, "dir");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!lstatSync(link).isSymbolicLink() || readlinkSync(link) !== target)
        console.warn(`Kept existing skill at ${link}`);
    }
  }
}

function install() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  mkdirSync(runtime, { recursive: true });
  execFileSync(
    "npm",
    [
      "install",
      "--prefix",
      runtime,
      "--install-links",
      "--ignore-scripts",
      "--prefer-offline",
      "--no-save",
      "--no-fund",
      "--no-audit",
      resolve(import.meta.dirname, "../.."),
    ],
    { cwd: runtime, stdio: "inherit" },
  );
  execFileSync(process.execPath, [server], {
    cwd: runtime,
    stdio: "ignore",
    timeout: 15000,
  });
  console.log(
    `XPMP installed. MCP command: ${JSON.stringify([process.execPath, server])}`,
  );
  linkSkills(join(home, ".agents/skills"));
  const options = { cwd: home, encoding: "utf8" };
  const codex = spawnSync("codex", ["mcp", "list", "--json"], options);
  if (codex.error?.code !== "ENOENT") {
    if (codex.status !== 0) throw Error("Could not read Codex MCP settings.");
    if (JSON.parse(codex.stdout).some(({ name }) => name === "xpmp"))
      console.log("Kept existing Codex xpmp configuration.");
    else
      execFileSync(
        "codex",
        ["mcp", "add", "xpmp", "--", process.execPath, server],
        options,
      );
  }
  const claude = spawnSync("claude", ["mcp", "get", "xpmp"], options);
  if (claude.error?.code !== "ENOENT") {
    if (claude.error) throw claude.error;
    linkSkills(join(home, ".claude/skills"));
    if (claude.status === 0)
      console.log("Kept existing Claude Code xpmp configuration.");
    else
      execFileSync(
        "claude",
        [
          "mcp",
          "add",
          "--scope",
          "user",
          "xpmp",
          "--",
          process.execPath,
          server,
        ],
        options,
      );
  }
  if (codex.error && claude.error)
    console.log(
      "No supported CLI found. Register the MCP command above in your client.",
    );
  else console.log("Restart your Agent to load XPMP.");
}

const args = process.argv.slice(2);
const command = args[0];
if (command === "wallet" && args[1] === "approval" && args.length <= 3) {
  const { configuredPayer } =
    await import("../../packages/core/src/xpmp/session.js");
  const { approvalMode, setApprovalMode } =
    await import("../../packages/core/src/approval.js");
  const payer = configuredPayer();
  if (!payer) {
    console.log(JSON.stringify({ state: "wallet_required" }));
    process.exitCode = 1;
  } else {
    try {
      if (args.length === 3) setApprovalMode(payer, args[2]);
      console.log(
        JSON.stringify({ wallet: payer.toBase58(), mode: approvalMode(payer) }),
      );
    } catch {
      console.error(
        "Cannot save approval mode. Use prompt or digest and check local permissions.",
      );
      process.exitCode = 1;
    }
  }
} else if (args.length === 2 && command === "wallet" && args[1] === "preview") {
  const { walletPreview } = await import("../../packages/core/src/wallet.js");
  console.log(JSON.stringify(await walletPreview()));
} else if (args.length === 2 && command === "wallet" && args[1] === "create") {
  const { payerName } = await import("../../packages/core/src/xpmp/session.js");
  const { runWallet } =
    await import("../../plugins/xpmp-mcp/skills/xpmp-wallet-create/wallet.js");
  runWallet("create", [payerName()]);
} else if (
  args.length === 1 &&
  (command === "status" || command === "signin")
) {
  const { sessionStatus, signIn } =
    await import("../../packages/core/src/xpmp/session.js");
  try {
    const status = await sessionStatus();
    if (command === "signin" && status.state === "login_required") {
      console.error(
        "Signing an XPMP sign-in message only. No transaction will be signed.",
      );
      const wallet = await signIn();
      console.log(JSON.stringify({ state: "signed_in", wallet }));
    } else {
      console.log(JSON.stringify(status));
    }
  } catch {
    console.error(
      command === "signin"
        ? "XPMP sign-in failed. Check the payer, local OWS credential and XPMP availability."
        : "Unable to verify the XPMP session.",
    );
    process.exitCode = 1;
  }
} else if (args.length) {
  console.error(
    "Usage: npx xpmp-mcp [wallet create|wallet preview|wallet approval [prompt|digest]|status|signin]",
  );
  process.exitCode = 2;
} else {
  try {
    install();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
