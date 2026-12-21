# Claim SOL creator fees

Use `/skill:xpmp-claim` in Pi. The `claim_earnings` MCP tool reads Solana mainnet through the configured RPC. It covers SOL trading fees owed directly to the configured OWS creator on XPMP's supported Meteora DBC config. See the returned XPMP wallet earnings page for migration, surplus, fee sharing, post-migration positions and other assets. The creator wallet always receives the claim first. A separately authorized transfer can follow finalization.

| Action | Inputs | Result |
| --- | --- | --- |
| `list` | None | Creator pools and gross fees in lamports. If the RPC restricts program scans, preview a known Mint directly. |
| `preview` | `mint` | Simulated network fee, account costs including any new token account rent, net lamports and a five-minute approval digest. |
| `submit` | `mint`, `approval` | Recheck the exact plan, use the shared timed OWS session or prompt for the wallet password and send once. |
| `status` | `mint` | Check the latest local claim receipt and finalized payer balance change. |

The payer must have SOL for fees and temporary account rent. A nonpositive net claim is blocked. Changed fees or expired approvals require another preview and owner confirmation. Use `/skill:xpmp-auto-sign` for the same signing interval as launches. An expired or replaced session during signing stops the claim. Local receipt files are under `~/.xpmp-mcp/earnings/`. An uncertain result blocks another claim for that Mint until resolved. Check status and the transaction signature before any recovery. A crash may leave a lock file. Verify the process has stopped and check for an existing receipt before manual recovery.

## Automatic withdrawals

Use `/skill:xpmp-withdraw`. Bind a public Solana wallet using `wallet_withdrawal` with `action: "bind"` and `address`. Check both addresses locally. The binding is local to the payer under `~/.xpmp-mcp/`. Address validation cannot establish ownership. Binding alone never enables transfers.

During a timed signing session, explicitly enable forwarding in a separate local confirmation. For example, `{"action":"enable","minimumLamports":1000000,"reserveLamports":20000000,"maxLamports":100000000}` sets a 0.001 SOL minimum, keeps at least 0.02 SOL in the payer at simulation and caps each transfer at 0.1 SOL. Defaults are one lamport minimum, zero reserve and no additional per-claim cap. There is no cumulative cap. Each enable replaces the limits. Use `status` to inspect, `disable` to stop in this process, or `unbind` to forget the destination. Rebinding, expiry, replacing the signing session or restarting the server clears authorization.

Only newly submitted, finalized claims can trigger a separate SOL transfer. The amount is the smallest of the actual net claim less transfer fee, spendable balance above reserve less fee, and the configured cap. Small amounts stay in the payer and never accumulate for a future sweep. If the claim does not finalize during the submission wait (about 25 seconds), no automatic transfer follows. Status checks never send funds. A transfer can fail independently of a successful claim. Check the separate transfer signature via claim status. Never retry an uncertain transfer.
