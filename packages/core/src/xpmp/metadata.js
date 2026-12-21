import { lookup } from "node:dns/promises";
import { get } from "node:https";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { importer } from "ipfs-unixfs-importer";
import { CID } from "multiformats/cid";
import { verifyMetadata, verifyImage, validateImage } from "../metadata.js";
import { request } from "./session.js";

const endpoint = "xlaunch/solana/v2/metadata";
const site = "https://xpmp.fun";
const gateway = "https://ipfs.io/ipfs/";
const maxBytes = 2097152;

async function fileCid(content) {
  for await (const file of importer(
    [{ content }],
    { put: async () => {} },
    { cidVersion: 1, rawLeaves: true },
  ))
    return file.cid.toString();
  throw Error("Missing content CID");
}

export function imageCid(uri) {
  if (uri.startsWith("ipfs://")) return CID.parse(uri.slice(7)).toString();
  const url = new URL(uri);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  )
    throw Error("Invalid image URL");
  const path =
    url.pathname.match(/^\/ipfs\/([^/]+)$/)?.[1] ??
    url.hostname.match(/^([a-z0-9]+)\.ipfs\./)?.[1];
  if (path && (url.pathname.startsWith("/ipfs/") || url.pathname === "/"))
    return CID.parse(path).toString();
  if (url.pathname.startsWith("/ipfs/") || path)
    throw Error("Expected a single IPFS image");
}

async function httpsImage(uri) {
  const url = new URL(uri);
  if (isIP(url.hostname) || url.hostname.startsWith("["))
    throw Error("Image host must be a domain");
  const { address } = await lookup(url.hostname, { family: 4 });
  if (ipaddr.parse(address).range() !== "unicast")
    throw Error("Public image host required");
  const response = await new Promise((resolve, reject) => {
    get(
      url,
      {
        agent: false,
        family: 4,
        lookup: (_host, _opts, cb) => cb(null, address, 4),
        signal: AbortSignal.timeout(10000),
      },
      resolve,
    ).on("error", reject);
  });
  if (response.statusCode !== 200) {
    response.destroy();
    throw Error("Image unavailable");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > maxBytes) throw Error("Image too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function metadataUrl(document) {
  return gateway + (await fileCid(Buffer.from(JSON.stringify(document))));
}

export async function prepareMetadata(input) {
  const { name, symbol, metadataUri, imageUri, imageBase64 } = input;
  if ([metadataUri, imageUri, imageBase64].filter(Boolean).length !== 1)
    throw Error("Choose one metadata or image source");
  const source = metadataUri ? await verifyMetadata(input) : undefined;
  const description = (input.description ?? source?.description ?? "").trim();
  if (description.length > 1000) throw Error("Description too long");
  let image, imageUrl;
  const path = source?.path ?? (imageUri && imageCid(imageUri));
  if (path) {
    if (!source) await verifyImage(`ipfs://${path}`);
    image = { kind: "ipfs", path };
    imageUrl = `ipfs://${path}`;
  } else {
    const bytes = imageUri
      ? await httpsImage(imageUri)
      : Buffer.from(imageBase64, "base64");
    if (
      bytes.length > maxBytes ||
      (imageBase64 && bytes.toString("base64") !== imageBase64)
    )
      throw Error("Invalid image data");
    validateImage(bytes);
    image = { kind: "upload", base64: bytes.toString("base64") };
    imageUrl = gateway + (await fileCid(bytes));
  }
  const fields = { name, symbol, description };
  const document = {
    ...fields,
    image: imageUrl,
    showName: true,
    createdOn: site,
    website: site,
  };
  const uri = await metadataUrl(document);
  return {
    uri,
    document,
    body: { ...fields, image, socials: { website: site, x: "", telegram: "" } },
  };
}

export async function stageMetadata(token, prepared, intentId) {
  const { data } = await request(
    endpoint,
    { ...prepared.body, intentId },
    token,
  );
  if (data.status !== "ok" || data.uri !== prepared.uri)
    throw Error("XPMP metadata CID mismatch");
  return data.uri;
}

export async function registerMetadata(
  token,
  { onchainUri: uri, mint, pool, config },
  signature,
  blockhash,
) {
  const { data } = await request(
    endpoint + "/register",
    { uri, mint, pool, config, signature, blockhash },
    token,
  );
  if (data.status !== "ok" || data.uri !== uri)
    throw Error("Metadata registration failed");
}
