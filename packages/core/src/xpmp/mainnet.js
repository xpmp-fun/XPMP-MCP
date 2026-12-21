import { Connection } from "@solana/web3.js";

export async function mainnet() {
  const rpc = new Connection(
    process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
    {
      commitment: "confirmed",
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        }),
    },
  );
  if (
    (await rpc.getGenesisHash()) !==
    "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
  )
    throw Error("Wrong network");
  return rpc;
}
