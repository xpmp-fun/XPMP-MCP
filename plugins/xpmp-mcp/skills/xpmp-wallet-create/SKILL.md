---
name: xpmp-wallet-create
description: Create or check the encrypted OWS payer for XPMP Solana mainnet launches on macOS, Linux or Windows with WSL2.
---

# XPMP wallet creation

Use this skill when the owner explicitly requests real wallets. For setup questions, explain the workflow without creating anything. This skill never transfers funds, signs transactions, or submits a launch.

1. Use the MCP server’s OWS_PAYER, defaulting to `xpmp-payer`. Use an owner-specified name if requested. Names start with a lowercase ASCII letter and contain up to 48 lowercase letters, digits or hyphens. XPMP reserves the Mint during preview. Never create or fund a local Mint for this flow.
2. Resolve the installed skill directory with realpath. The package root is four levels up. Run `node <skill-dir>/wallet.js check <payer-name>` with the same OWS_VAULT as MCP. If found, report only the public address and preserve it. Never delete, replace or rename a wallet.
3. Only for a requested missing payer, run `node apps/mcp/cli.js wallet create` from the installed package root with the same OWS_PAYER and OWS_VAULT. The equivalent terminal command is `npx xpmp-mcp wallet create`. Ask the owner to enter a unique passphrase of at least 8 characters twice at the local password prompts. If no dialog is available, have the owner run the command in their own Linux or WSL2 terminal. Never request secrets in chat, inspect encrypted wallet files or log dialog output. On cancellation or failure check the name once and stop.
4. Check the wallet again. Report the public SOL funding address and OWS_PAYER name. Remind the owner to keep an offline encrypted backup, store the passphrase separately and verify recovery before funding. Wallet setup grants no authorization to log in, sign or submit.
