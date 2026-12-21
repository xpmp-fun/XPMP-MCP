import { CID } from "multiformats/cid";
import { importer } from "ipfs-unixfs-importer";
import { imageSize } from "image-size";

const defaultGateways = [
  "https://ipfs.metaplex.com",
  "https://ipfs.filebase.io",
  "https://gateway.pinata.cloud",
  "https://ipfs.versecontent.com",
  "https://ipfs.orbitor.dev",
  "https://ipfs.daodao.zone",
  "https://ipfs.transientusercontent.xyz",
  "https://ipfs.blockfrost.dev",
  "https://ipfs.thegraph.com",
  "https://ipfs.io",
];

function gateways() {
  const configured = process.env.XPMP_IPFS_GATEWAYS;
  if (configured === undefined) return defaultGateways;
  const origins = configured.split(",").map((value) => {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" || url.href !== url.origin + "/")
      throw Error("Invalid IPFS gateway origin");
    return url.origin;
  });
  return [...new Set(origins)];
}

class InvalidContent extends Error {}

async function readCid(uri, limit) {
  const id = uri.replace(/^https:\/\/ipfs\.io\/ipfs\/|^ipfs:\/\//, "");
  const cid = CID.parse(id);
  if (id !== cid.toString()) throw Error("Noncanonical CID");
  const deadline = AbortSignal.timeout(20000);
  let failure;
  for (const origin of gateways()) {
    if (deadline.aborted) break;
    try {
      const res = await fetch(`${origin}/ipfs/${id}`, {
        signal: AbortSignal.any([deadline, AbortSignal.timeout(6000)]),
        redirect: "error",
      });
      if (res.ok && res.body)
        return await verifiedContent(res.body, cid, limit);
      await res.body?.cancel();
    } catch (error) {
      if (error instanceof InvalidContent) failure = error;
    }
  }
  throw failure ?? Error("IPFS unavailable");
}

async function verifiedContent(body, cid, limit) {
  let size = 0;
  const chunks = [];
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) throw new InvalidContent("File too large");
    chunks.push(chunk);
  }
  const content = Buffer.concat(chunks);
  for await (const file of importer(
    [{ content }],
    { put: async () => {} },
    {
      cidVersion: cid.version,
      rawLeaves: cid.version === 1,
    },
  )) {
    if (file.cid.equals(cid)) return content;
  }
  throw new InvalidContent("CID mismatch");
}

export async function verifyMetadata({ name, symbol, metadataUri }) {
  const doc = JSON.parse(await readCid(metadataUri, 65536));
  if (
    doc.name !== name ||
    doc.symbol !== symbol ||
    typeof doc.image !== "string" ||
    (doc.description !== undefined &&
      (typeof doc.description !== "string" || doc.description.length > 1000))
  ) {
    throw Error("Invalid metadata");
  }
  await verifyImage(doc.image);
  return { path: doc.image.split("/").at(-1), description: doc.description };
}

export async function verifyImage(uri) {
  validateImage(await readCid(uri, 2097152));
}

export function validateImage(bytes) {
  const image = imageSize(bytes);
  if (
    !["png", "jpg", "gif", "webp"].includes(image.type) ||
    Math.min(image.width, image.height) < 64
  ) {
    throw Error("Invalid image");
  }
}
