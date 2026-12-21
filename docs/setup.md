# Client configuration

Run `npx xpmp-mcp` from a trusted directory. Restart your Agent after installation. The installer links the three skills under `~/.agents/skills` and, when Claude Code is available, `~/.claude/skills`. It preserves existing entries. If you use a different client, link the directories under `plugins/xpmp-mcp/skills` into its skills directory.

The installation lives in `~/.xpmp-mcp/runtime/node_modules/xpmp-mcp`, independent of the npx cache. For other clients use the command and argument printed by the installer. Replace the example path below with the absolute server path. For a source checkout, run `npm ci` and use the checkout’s server path instead.

```json
{
  "mcpServers": {
    "xpmp": {
      "command": "node",
      "args": ["/absolute/path/to/xpmp-mcp/apps/mcp/server.js"],
      "env": { "OWS_PAYER": "xpmp-payer" }
    }
  }
}
```

- Use a funded [OWS](https://github.com/open-wallet-standard/core) payer. The default name is `xpmp-payer`. Set `OWS_VAULT` for a nondefault vault.
- SOLANA_RPC_URL optionally overrides the public mainnet RPC. Use a trusted endpoint. The server checks the genesis hash before chain operations.

## Optional project dependency

To keep XPMP-MCP in your project dependencies, run this in the project directory.

```sh
npm i xpmp-mcp
```

This installs the package locally. Run `npx xpmp-mcp` to configure the Agent.

## Wallet and login

Use macOS or glibc Linux on x64 or ARM64. On Windows, run Node.js, npm and the Agent inside the same WSL2 Linux distribution.

- macOS uses a system password dialog.
- Linux and WSL2 hide input in an interactive Bash terminal. Background MCP signing uses Zenity with a graphical session (WSLg on Windows). On Ubuntu or Debian, install it with `sudo apt install zenity`.
- Without a prompt, wallet creation stops. For headless sign-in and approved signing, a locally injected `OWS_TOKEN` takes precedence over prompts. Never share secrets in chat, tool arguments or configuration files.

Create a local OWS payer only if you need one.

```sh
npx xpmp-mcp wallet create
```

The default name is `xpmp-payer`. Use the same `OWS_PAYER` and `OWS_VAULT` settings as the MCP server. Existing wallets are never replaced. Enter a unique passphrase of at least eight characters twice at the local prompts. Never put it in a command or chat. The command prints only the wallet name and public Solana address. It does not sign in or transfer funds.

Use the `xpmp-wallet-create` skill to check the payer. Back up the encrypted wallet and verify recovery before funding. No local Mint wallet is required.

Check the current wallet session from any directory.

```sh
npx xpmp-mcp status
```

This command reports `wallet_required`, `login_required` or `signed_in`. It verifies a saved session with XPMP without signing or changing client settings. A verification failure exits with an error.

To sign in with the configured OWS wallet, run

```sh
npx xpmp-mcp signin
```

The command reuses an active session. When a new session is needed, it signs a Solana sign-in message for https://xpmp.fun and verifies the wallet. It cannot submit a transaction. MCP tools never start sign-in automatically.

Keep `~/.xpmp-mcp/` private. It contains the session cookie, reservation proofs and launch receipts including signed transaction bytes. The Mint seed is never written to disk by the MCP server. Remove the local session file to stop using the cached login.
