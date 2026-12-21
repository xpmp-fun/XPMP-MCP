import { spawnSync } from "node:child_process";

export class PromptCanceled extends Error {}

const prompts = {
  create: "XPMP: enter a new OWS wallet passphrase (at least 8 characters)",
  confirm: "XPMP: repeat the passphrase",
  signin: "Sign in to XPMP only. No transaction. Enter the payer passphrase.",
  launch:
    "Sign the approved XPMP mainnet launch transaction. Enter the payer passphrase.",
};

function promptSecret(purpose, details) {
  const prompt = details ?? prompts[purpose];
  if (process.platform === "darwin")
    return spawnSync("/usr/bin/osascript", ["-", prompt], {
      input: `on run argv
return text returned of (display dialog (item 1 of argv) default answer "" with hidden answer)
end run`,
      stdio: ["pipe", "pipe", "pipe"],
    });
  if (process.platform === "linux") {
    if (
      purpose !== "launch" &&
      process.stdin.isTTY &&
      process.stderr.isTTY &&
      !process.stdin.isRaw
    ) {
      const result = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          "-c",
          'IFS= read -r -s -p "$1 " secret || exit 1; printf "%s" "$secret"',
          "xpmp",
          prompt,
        ],
        { env: { LC_ALL: "C.UTF-8" }, stdio: ["inherit", "pipe", "inherit"] },
      );
      process.stderr.write("\n");
      return result;
    }
    if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
      return spawnSync("/usr/bin/zenity", ["--password", `--title=${prompt}`], {
        stdio: ["ignore", "pipe", "ignore"],
      });
  }
  throw Error("No local password prompt available");
}

export function credential(purpose, details) {
  if (
    !details &&
    (purpose === "signin" || purpose === "launch") &&
    process.env.OWS_TOKEN
  )
    return process.env.OWS_TOKEN;
  const { status, stdout, stderr } = promptSecret(purpose, details);
  try {
    if (
      status === 1 &&
      (process.platform === "linux" || stderr?.includes("(-128)"))
    )
      throw new PromptCanceled("Canceled");
    if (status !== 0 || !stdout) throw Error("Canceled or unavailable prompt");
    const secret = stdout.toString().replace(/\n$/, "");
    if (!secret || /[\r\n\0]/.test(secret)) throw Error("Invalid passphrase");
    return secret;
  } finally {
    stdout?.fill(0);
  }
}
