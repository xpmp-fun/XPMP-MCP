---
name: xpmp-signin
description: Check the XPMP wallet session or sign in to xpmp.fun with the local OWS Solana payer. Use for XPMP sign-in requests and login_required responses.
---

# XPMP sign-in

1. Resolve the installed skill directory with realpath. From that directory, use the checkout four levels up. Run `node apps/mcp/cli.js status` from the checkout with the same OWS_PAYER and OWS_VAULT settings as the MCP server. The default payer is `xpmp-payer`. Report only the state and public wallet address.
2. If the state is `signed_in`, reuse the session and stop. For a status check or a no-signing request, stop after the check even if the result is `login_required`. If the state is `wallet_required` or the check fails, report the failure without attempting to sign in.
3. Only when the owner explicitly authorizes XPMP sign-in for this wallet and the result is `login_required`, run `node apps/mcp/cli.js signin` once. Explain that it signs a Solana sign-in message for https://xpmp.fun. The owner enters the password locally in a dialog or their own Linux or WSL2 terminal. Never ask for secrets in chat, inspect the session file, print credentials or change launch approvals.
4. Stop on cancellation or failure. After success, confirm the session with `node apps/mcp/cli.js status`. Sign-in grants no permission to reserve a Mint, claim a seed, sign a transaction or broadcast one.
