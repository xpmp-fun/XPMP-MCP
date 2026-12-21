export const config = "wUcjPFnB3XR1esfAeVGfUpo6manAyqq8r6oua9zSLC4";
export const quote = "So11111111111111111111111111111111111111112";
export const claimer = "4v1U9Qp6edhb9woif9ZqYE3am2M4khAASqoUsiDrVtvj";

export async function launchTerms() {
  const res = await fetch("https://api.xpmp.fun/api/xlaunch/solana/config", {
    signal: AbortSignal.timeout(10000),
    redirect: "error",
  });
  if (!res.ok) throw Error("XPMP API unavailable");
  const body = await res.json();
  const row = body.configs?.find((c) => c.config === config);
  if (
    body.status !== "ok" ||
    row?.quoteMint !== quote ||
    row.feeClaimer !== claimer ||
    row.terms?.poolCreationFeeSol !== "0" ||
    row.decimals !== 6 ||
    row.supply !== "1000000000"
  ) {
    throw Error("Unsupported XPMP configuration");
  }
  return {
    config,
    quote,
    supply: row.supply,
    decimals: row.decimals,
    terms: row.terms,
  };
}
