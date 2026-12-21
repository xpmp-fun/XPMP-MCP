---
name: xpmp-auto-sign
description: Manage the shared XPMP OWS auto-signing timer for token launches and creator fee claims. 发射和领取收益共用授权时长。 开启、调整自动签名授权时长，查询剩余时间，关闭或撤销自动授权。
---

# XPMP timed auto-signing

Use the owner's language and the current MCP server's `wallet_auto_sign` tool. Never obtain or expose passwords, tokens or vault files. Do not submit a launch or earnings claim, sign in or change wallet settings here.

- For a status request use `{"action":"status"}`. Report the returned scopes (older sessions without scopes cover launches only), full public address, state, duration, expiration with time zone and remaining time when available. A CLI subprocess cannot inspect this session.
- Enable or change duration only on an explicit owner request. Ask for a missing or ambiguous duration. Convert hours or days to positive whole minutes without rounding. Explain that the session covers one payer on Solana mainnet, uses one shared expiry for multiple token launches and earnings claims to that wallet without repeated password prompts and has no cumulative spending cap. Changing duration starts a new interval from confirmation. For example, for 2 hours call `{"action":"enable","durationMinutes":120}`. Have the owner verify the payer and duration and enter the OWS password only in the local system dialog. Each transaction requires explicit owner approval. The separate `/skill:xpmp-auto-execute` mode accepts direct, specific execution commands without a second confirmation. Starting or replacing this timer disables that mode and clears automatic withdrawals. A separate `/skill:xpmp-withdraw` confirmation is required for forwarding earnings. Changing or disabling the timer applies to both operations.
- For an explicit stop request use `{"action":"disable"}`. This affects only the connected MCP process. Warn if revocation is unconfirmed. Never renew automatically.
- On `invalid_passphrase`, tell the owner in their language that the wallet could not be unlocked. In Chinese say “OWS 钱包密码可能有误，解锁失败。请核对密码后重新申请授权，密码只在本地弹窗中输入。” On `authorization_canceled`, report cancellation. On `authorization_not_confirmed`, report an unconfirmed authorization without guessing the cause. In all three cases query status to check whether a previous interval is still active. Do not retry automatically.
- Report the returned state. For `approval_mode_conflict`, explain that the owner must use prompt mode without an XPMP_APPROVAL override. Never change it yourself. On missing tool or other errors, stop and report them.
