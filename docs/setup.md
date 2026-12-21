# Client configuration

Run `npx xpmp-mcp` from a trusted directory. Restart your Agent after installation. The installer links the nine skills under `~/.agents/skills` and, when Claude Code is available, `~/.claude/skills`. It preserves existing entries. If you use a different client, link the directories under `plugins/xpmp-mcp/skills` into its skills directory.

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
- Without a prompt, wallet creation stops. For headless sign-in and exact environment digest approval, a locally injected `OWS_TOKEN` takes precedence over prompts. Never share secrets in chat, tool arguments or configuration files.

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

## Wallet approval

Run `npx xpmp-mcp wallet approval` to inspect the configured payer's launch mode. Add `prompt` (default) or `digest` to save a setting for this public address under `~/.xpmp-mcp/`. Changes apply on the next request. Only the local CLI can modify this setting. No password is saved.

In prompt mode the Agent must pass the digest of a successful preview after your explicit approval. Check the local dialog before entering your OWS passphrase. A canceled or unavailable dialog stops submission even with `OWS_TOKEN`. Previews made by older versions need refreshing.

Digest mode requires the owner to set `XPMP_APPROVAL` to the exact preview digest in the MCP server environment and restart it. A nonempty environment digest takes precedence in either mode and blocks any other plan. Clear it and restart after use. Neither mode grants blanket permission to submit.

## Timed OWS auto-signing

In Pi, use `/skill:xpmp-auto-sign` and specify a positive whole number of minutes. The `wallet_auto_sign` tool accepts `{"action":"enable","durationMinutes":30}`, `{"action":"status"}` or `{"action":"disable"}`. Enable and duration changes require a local password dialog and start a fresh interval. Use prompt mode without an environment approval override. Canceling the dialog leaves any existing session unchanged.

A single duration covers token launches and creator fee claims to this wallet. Changing or disabling the timer applies to both. Neither action extends the interval by use. Sign-in remains separate. The signing token stays in this MCP process. Restarting loses it. OWS scopes the key to the payer, Solana mainnet and expiry. XPMP checks the preview digest, simulation and per-launch estimate. The Agent must obtain explicit approval for each launch or claim. A client with access to this process can request multiple submissions without password prompts. There is no cumulative spending cap. Disable before switching wallets or approval modes. A hard process kill can leave a key record in OWS until expiry. CLI wallet previews cannot inspect a running MCP session.

## One-command execution

Use `/skill:xpmp-auto-execute` after enabling timed signing. The independent `wallet_auto_execute` switch defaults to off. Enable requires local confirmation. Only explicit commands for a specific launch or claim authorize immediate submission after preview. Bare links and preview requests never submit. The Agent interprets user intent. The server verifies the session ID, preview digest and simulation. Anyone controlling this MCP client can request execution while enabled.

Optional `maxLaunchLamports` (default 50,000,000), `totalLaunchLamports` and `maxLaunches` limit simulated launch attempts. Count and total default to unlimited. Attempts consume budget before Mint claim even on uncertain outcomes. These limits do not cap actual chain spending. Creator fee claims require positive estimated net proceeds. Enabling again resets counters. Disabling preserves timed signing. Replacing the signing session clears the switch.

Keep `~/.xpmp-mcp/` private. It contains the session cookie, reservation proofs and launch receipts including signed transaction bytes. The Mint seed is never written to disk by the MCP server. Remove the local session file to stop using the cached login.
