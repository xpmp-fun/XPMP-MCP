# XPMP-MCP

Create a wallet, sign in and launch Solana tokens with a local MCP server and three Agent Skills. Launch from an X post or supply your own token details.

## Setup

Use Node.js 22.14+ and npm on macOS, glibc Linux or Windows with WSL2. In WSL2, run Node.js and your Agent in the same Linux distribution.

```sh
npx xpmp-mcp
```

Restart your Agent. The installer connects Codex and Claude Code when their CLIs are on PATH. It preserves existing entries and prints the server path for other clients.

To add XPMP-MCP to a project, run `npm i xpmp-mcp` in the project directory. Run `npx xpmp-mcp` separately to configure your Agent.

Run `npx xpmp-mcp wallet create` to create a local payer wallet. Back it up before funding. On Linux and WSL2, install Zenity for graphical password prompts when signing from your Agent.

Check your session with `npx xpmp-mcp status`. To sign in, run `npx xpmp-mcp signin`. Sign-in never authorizes a transaction.

Launches use real SOL on mainnet and require separate approval. Keep credentials private.

[Client and wallet setup](https://github.com/xpmp-fun/XPMP-MCP/blob/main/docs/setup.md) · [Launch guide](https://github.com/xpmp-fun/XPMP-MCP/blob/main/docs/launch.md) · [MIT license](LICENSE)
