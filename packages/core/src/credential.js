import { spawnSync } from "node:child_process";

const prompts = {
  create: "XPMP: enter a new OWS wallet passphrase (at least 8 characters)",
  confirm: "XPMP: repeat the passphrase",
  signin: "Sign in to XPMP only. No transaction. Enter the payer passphrase.",
  launch:
    "Sign the approved XPMP mainnet launch transaction. Enter the payer passphrase.",
};

function promptSecret(purpose) {
  const prompt = prompts[purpose];
  if (process.platform === "darwin")
    return spawnSync("/usr/bin/osascript", ["-"], {
      input: `return text returned of (display dialog "${prompt}" default answer "" with hidden answer)`,
      stdio: ["pipe", "pipe", "ignore"],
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

export function credential(purpose) {
  if ((purpose === "signin" || purpose === "launch") && process.env.OWS_TOKEN)
    return process.env.OWS_TOKEN;
  const { status, stdout } = promptSecret(purpose);
  try {
    if (status !== 0 || !stdout) throw Error("Canceled");
    const secret = stdout.toString().replace(/\n$/, "");
    if (!secret || /[\r\n\0]/.test(secret)) throw Error("Invalid passphrase");
    return secret;
  } finally {
    stdout?.fill(0);
  }
}
