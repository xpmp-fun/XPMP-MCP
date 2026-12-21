import { sessionStatus, signIn } from "../../packages/core/src/xpmp/session.js";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--check")) {
  console.error("Usage: node apps/mcp/signin.js [--check]");
  process.exitCode = 2;
} else {
  try {
    const status = await sessionStatus();
    if (args[0] === "--check" || status.state !== "login_required") {
      console.log(JSON.stringify(status));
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
