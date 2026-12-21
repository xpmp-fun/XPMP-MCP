# XPMP-MCP

Create a wallet, sign in and launch Solana tokens with a local MCP server and nine Agent Skills. Launch from an X post or supply your own token details.

## Setup

Use Node.js 22.14+ and npm on macOS, glibc Linux or Windows with WSL2. In WSL2, run Node.js and your Agent in the same Linux distribution.

```sh
npx xpmp-mcp
```

Restart your Agent. The installer connects Codex and Claude Code when their CLIs are on PATH. It preserves existing entries and prints the server path for other clients.

To add XPMP-MCP to a project, run `npm i xpmp-mcp` in the project directory. Run `npx xpmp-mcp` separately to configure your Agent.

Run `npx xpmp-mcp wallet create` to create a local payer wallet. Back it up before funding. On Linux and WSL2, install Zenity for graphical password prompts when signing from your Agent.

Use `/skill:xpmp-wallet-preview` in Pi or run `npx xpmp-mcp wallet preview` to see the configured payer, public address, confirmed SOL balance and XPMP session status.

Check your session with `npx xpmp-mcp status`. To sign in, run `npx xpmp-mcp signin`. Sign-in never authorizes a transaction.

Use `/skill:xpmp-preview` in Pi to review the complete staged metadata JSON, reserved Mint and simulated costs before signing. Preview can upload content and reserve an address.

The default wallet approval mode prompts locally for each reviewed launch. Run `npx xpmp-mcp wallet approval` to check the mode.

Use `/skill:xpmp-auto-sign` to authorize a limited OWS session, check remaining time or revoke it. Specify the duration, for example 30 minutes. Each submission still requires explicit approval.

Use `/skill:xpmp-claim` to check XPMP DBC creator fees and preview a SOL claim for one Mint. Review the estimated net proceeds and approve each claim. Launches and claims share one auto-signing timer. Without an active session, claims require local password confirmation. [Claim instructions](plugins/xpmp-mcp/skills/xpmp-claim/SKILL.md)

Use `/skill:xpmp-auto-execute` to let a direct, unambiguous launch or claim command authorize one submission during an active signing session. [Execution settings](docs/setup.md#one-command-execution)

Use `/skill:xpmp-withdraw` to bind a Solana wallet and separately authorize automatic forwarding of new, finalized creator fee earnings during the current signing session. [Withdrawal settings](docs/earnings.md#automatic-withdrawals)

Launches use real SOL on mainnet and require separate approval. Keep credentials private.

[Client and wallet setup](https://github.com/xpmp-fun/XPMP-MCP/blob/main/docs/setup.md) · [Launch guide](https://github.com/xpmp-fun/XPMP-MCP/blob/main/docs/launch.md) · [MIT license](LICENSE)
