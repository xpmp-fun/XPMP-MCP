import {
  payerKey,
  session,
  signIn,
} from "../../packages/core/src/xpmp/session.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--check")) {
  console.error("Usage: node apps/mcp/signin.js [--check]");
  process.exitCode = 2;
} else {
  try {
    const wallet = payerKey().toBase58();
    if (await session(wallet)) {
      console.log(JSON.stringify({ state: "signed_in", wallet }));
    } else if (args[0] === "--check") {
      console.log(JSON.stringify({ state: "login_required", wallet }));
    } else {
      console.error(
        "Signing an XPMP sign-in message only. No transaction will be signed.",
      );
      const verified = await signIn();
      console.log(JSON.stringify({ state: "signed_in", wallet: verified }));
    }
  } catch {
    console.error(
      "XPMP session check or sign-in failed. Check the payer, local OWS credential and XPMP availability.",
    );
    process.exitCode = 1;
  }
}
