import { randomUUID } from "node:crypto";
import { config } from "./api.js";
import { imageCid } from "./metadata.js";
import { digest, saveReservation } from "./mint.js";
import { request } from "./session.js";

const path = "xlaunch/solana/v2/quick-launch/";
export function postIdOf(post) {
  if (/^[0-9]{1,25}$/.test(post)) return post;
  const match =
    /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(?:[a-z0-9_]{1,15}|i\/web)\/status\/([0-9]{1,25})\/?(?:[?#].*)?$/i.exec(
      post,
    );
  if (!match) throw Error("Invalid X post");
  return match[1];
}
function candidate(
  postId,
  candidateId,
  { name, symbol, description, iconUrl },
) {
  const item = { name, symbol, description, iconUrl };
  if (
    !Object.values(item).every((x) => typeof x === "string") ||
    !name ||
    !symbol ||
    Buffer.byteLength(name) > 32 ||
    Buffer.byteLength(symbol) > 10 ||
    description.length > 1000 ||
    !iconUrl ||
    iconUrl.length > 2048 ||
    digest([postId, item]) !== candidateId
  )
    throw Error("Invalid candidate");
  return item;
}
export async function discover(postId) {
  const { data } = await request(path + postId);
  if (
    data.status !== "ok" ||
    data.postId !== postId ||
    !Array.isArray(data.concepts)
  )
    throw Error("Invalid candidates");
  return {
    state: "candidates",
    postId,
    candidates: data.concepts.map(({ candidateId, ...item }) => ({
      candidateId,
      ...candidate(postId, candidateId, item),
    })),
  };
}
export async function prepareQuick(token, store, selection, policyRevision) {
  const prior = store.current;
  const intentId =
    (prior?.policyRevision === policyRevision &&
      !prior.address &&
      prior.intentId) ||
    randomUUID();
  store.save({ intentId, policyRevision });
  const { data } = await request(
    path + "prepare",
    { ...selection, config, policyRevision, intentId },
    token,
  );
  if (
    data.status !== "ok" ||
    data.config !== config ||
    data.policyRevision !== policyRevision ||
    data.postId !== selection.postId ||
    data.candidateId !== selection.candidateId ||
    typeof data.document !== "string" ||
    Buffer.byteLength(data.document) > 16384
  )
    throw Error("Invalid preparation");
  const document = JSON.parse(data.document);
  if (JSON.stringify(document) !== data.document)
    throw Error("Noncanonical metadata");
  return saveReservation(store, data, {
    policyRevision,
    uri: data.uri,
    document,
    candidate: data.candidate,
  });
}
export function checkQuick(record, { postId, candidateId }) {
  const { name, symbol, description, iconUrl } = candidate(
    postId,
    candidateId,
    record.candidate,
  );
  const { image, showName, website, createdOn, ...fields } = record.document;
  const cid = imageCid(iconUrl);
  if (
    fields.name !== name ||
    fields.symbol !== symbol ||
    fields.description !== description ||
    Object.keys(fields).length !== 3 ||
    showName !== true ||
    website !== "https://xpmp.fun" ||
    createdOn !== website ||
    !imageCid(image) ||
    (cid
      ? image !== "ipfs://" + cid
      : !image.startsWith("https://ipfs.io/ipfs/"))
  )
    throw Error("Candidate metadata mismatch");
}
