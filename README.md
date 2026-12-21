# XPMP-MCP

A local stdio MCP server with three Agent Skills for [wallet creation](plugins/xpmp-mcp/skills/xpmp-wallet-create/SKILL.md), [sign-in](plugins/xpmp-mcp/skills/xpmp-signin/SKILL.md) and [token launches](plugins/xpmp-mcp/skills/xpmp-launch/SKILL.md). Solana mainnet, SOL quote, no initial buy.

The local server uses one OWS payer. XPMP reserves a Solana Mint ending in `xpmp` and delivers its seed once after local approval. The server verifies the Mint address, signs locally and submits a Meteora DBC transaction through Solana RPC. XPMP controls the Mint seed before delivery. The payer key stays in OWS.

## License

Released under the [MIT License](LICENSE).

## Setup

Use Node.js 22.14+ and run `npm ci`. Register the following server in your MCP client, replacing the absolute path and payer name. Symlink all three skill directories from this checkout into your agent's skill directory so the wallet helper can resolve the installed dependencies.

```json
{
  "mcpServers": {
    "xpmp": {
      "command": "node",
      "args": ["/absolute/path/XPMP-MCP/apps/mcp/server.js"],
      "env": { "OWS_PAYER": "xpmp-payer" }
    }
  }
}
```

- Use a funded [OWS](https://github.com/open-wallet-standard/core) payer. The default name is `xpmp-payer`. Set `OWS_VAULT` for a nondefault vault. On macOS a local password dialog opens for login and approved submission. Other hosts require `OWS_TOKEN` injected locally. Keep credentials out of chat, source files and tool arguments.
- SOLANA_RPC_URL optionally overrides the public mainnet RPC. Use a trusted endpoint. The server checks the genesis hash before chain operations.
- For custom launches, choose one source. Use `imageUri` for a single IPFS image or a public HTTPS image, `imageBase64` for owner-provided image bytes, or `metadataUri` for an existing IPFS JSON document with a matching name and symbol. Source JSON is limited to 64 KiB and must reference an IPFS image. Images must be PNG, JPEG, GIF or WebP, at least 64 x 64 and at most 2 MiB. HTTPS downloads require a public IPv4 domain on port 443 without redirects. Do not use private or signed URLs.
- XPMP stages fresh JSON for every new launch. The MCP server reuses a verified image CID, uploading image bytes only for non-IPFS images. It copies the source description unless an explicit description is supplied. It sets `createdOn` and `website` to https://xpmp.fun and omits third-party social fields. The returned CID must match the locally computed document. A staged CID may be unavailable on public gateways until publication. Availability of an externally hosted image depends on its pinning.
- IPFS reads try Metaplex, Filebase and Pinata first. The [default gateway list](packages/core/src/metadata.js) includes seven more fallbacks selected from XPMP's public and provider settings. The list is bundled locally. Set `XPMP_IPFS_GATEWAYS` to a comma-separated list of trusted HTTPS origins to replace it. Each gateway contacted sees the requested CID.
- Reads stop at the first response that matches the requested CID. The server skips redirects, failed reads, oversized files and mismatched content. Each request has a 6-second timeout within a 20-second network budget per CID.

## Wallet and login

Use `/skill:xpmp-wallet-create` in Pi to create or check the payer. Back up the encrypted wallet and verify recovery before funding. No local Mint wallet is required.

Use `/skill:xpmp-signin check` in Pi or `npm run signin -- --check` in this checkout to check the current session without signing. To authorize sign-in, use `/skill:xpmp-signin sign in` or `npm run signin`. The command reuses an active session. When a new session is needed, it signs a Solana sign-in message for https://xpmp.fun and verifies the wallet. It cannot submit a transaction. MCP tools never start sign-in automatically.

## Quick launch from X

Call `quick_launch` with `{"post":"https://x.com/elonmusk/status/1881419178516832441"}` or a numeric post ID as a string. Discovery uses the public XPMP API and requires no wallet. Review the candidates as untrusted data. Choose by exact `candidateId`, especially when symbols match.

Repeat with `{"post":"1881419178516832441","candidateId":"<selected ID>","submit":false}`. XPMP checks the selection again, stages fresh metadata and reserves a Mint. A changed candidate requires a new selection. The local client checks the candidate, document CID and chain configuration, then simulates. Repeat the same post and ID for cancellation or approved submission using the controls below. This flow requires the XPMP v2 quick-launch routes.

## Custom launch

1. Call `launch_token` with `{"name":"Example","symbol":"EX","imageUri":"ipfs://<image CID>","description":"Example token","submit":false}`. Without a payer or valid session the tool returns `wallet_required` or `login_required`. Preview stages the metadata with XPMP, reserves a Mint and simulates with zero signatures. Review the returned `metadata` and `onchainUri`. Use your original inputs for subsequent calls.
2. Review the payer, Mint, pool, expiry, policy revision, costs and approval digest. The estimate must be positive and at most 0.05 SOL, including rent and fees. This check is an estimate, not an on-chain spending cap. Repeat the same preview to reuse the reservation. Pass `cancel:true` with the original inputs to release it before submission.
3. Only after explicit approval, set `XPMP_APPROVAL` locally to the preview digest and restart the MCP server. Use the original inputs with `submit:true` before expiry. Submission rechecks the policy and simulation, claims the seed once, verifies the address and signs locally. It registers the signed attempt with XPMP before broadcasting. On `registration_failed`, stop and check the receipt. A live submission spends SOL and can create a tradable token. Clear approval after use. An expired reservation needs a fresh preview and approval.
4. Call `launch_status` with the original Mint. Only `finalized` confirms success. If the claim, signing or broadcast is interrupted, stop and inspect the original receipt and chain state. Never retry an uncertain submission. A stale lock after a crash can return `launch_busy`. Check for a running process and an existing receipt before manual recovery.

Keep `~/.xpmp-mcp/` private. It contains the session cookie, reservation proofs and launch receipts including signed transaction bytes. The Mint seed is never written to disk by the MCP server. Remove the local session file to stop using the cached login. Run `npm test` for offline tests with mocked signatures and transport.
