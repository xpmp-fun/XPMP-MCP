import test from "node:test";
import { syncBuiltinESMExports } from "node:module";
import childProcess, { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { importer } from "ipfs-unixfs-importer";
import ows, { createWallet } from "@open-wallet-standard/core";
import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  DynamicBondingCurveClient,
  DYNAMIC_BONDING_CURVE_PROGRAM_ID,
} from "@meteora-ag/dynamic-bonding-curve-sdk";
import {
  signInMessage,
  localDir,
  signIn,
  sessionStatus,
} from "../packages/core/src/xpmp/session.js";
import {
  digest,
  validateReservation,
  withReservation,
} from "../packages/core/src/xpmp/mint.js";
import {
  prepareMetadata,
  stageMetadata,
} from "../packages/core/src/xpmp/metadata.js";
import { verifyMetadata } from "../packages/core/src/metadata.js";
import { setExecution, autoStatus } from "../packages/core/src/auto-sign.js";
import { walletAutoSign } from "../packages/core/src/approval.js";
import { autoToken } from "../packages/core/src/auto-sign.js";
import { launch, quickLaunch, status } from "../packages/core/src/launch.js";
import { config, quote, claimer } from "../packages/core/src/xpmp/api.js";

const input = { name: "Example", symbol: "EX" };

test("stdio exposes launch tools and read-only wallet preview and rejects invalid arguments", async (t) => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["apps/mcp/server.js"],
    }),
  );
  t.after(() => client.close());
  const result = await client.listTools();
  assert.deepEqual(result.tools.map((x) => x.name).sort(), [
    "claim_earnings",
    "launch_status",
    "launch_token",
    "quick_launch",
    "wallet_auto_execute",
    "wallet_auto_sign",
    "wallet_preview",
    "wallet_withdrawal",
  ]);
  for (const tool of result.tools.filter((x) =>
    ["launch_token", "quick_launch"].includes(x.name),
  )) {
    assert.equal(tool.inputSchema.properties.approval.type, "string");
  }
  const preview = result.tools.find((tool) => tool.name === "wallet_preview");
  assert.equal(preview.annotations.readOnlyHint, true);
  for (const args of [
    { action: "submit", mint: PublicKey.default.toBase58() },
    { action: "list", receiver: "other" },
  ]) {
    assert.equal(
      (await client.callTool({ name: "claim_earnings", arguments: args }))
        .isError,
      true,
    );
  }
  for (const args of [
    { action: "enable", address: PublicKey.default.toBase58() },
    { action: "enable", minimumLamports: 100, maxLamports: 1 },
    { action: "bind" },
    { action: "status", reserveLamports: 200 },
  ]) {
    assert.equal(
      (await client.callTool({ name: "wallet_withdrawal", arguments: args }))
        .isError,
      true,
    );
  }
  const missingDuration = await client.callTool({
    name: "wallet_auto_sign",
    arguments: { action: "enable" },
  });
  assert.equal(missingDuration.isError, true);
  const bad = await client.callTool({
    name: "launch_token",
    arguments: { ...input, metadataUri: "file:///tmp/image" },
  });
  assert.equal(bad.isError, true);
});

test("metadata and image must match both CIDs", async (t) => {
  const files = new Map();
  async function add(content) {
    for await (const f of importer(
      [{ content }],
      { put: async () => {} },
      { cidVersion: 1, rawLeaves: true },
    )) {
      files.set("https://ipfs.io/ipfs/" + f.cid, content);
      return "ipfs://" + f.cid;
    }
  }
  const image = await add(
    Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000040000000400802000000",
      "hex",
    ),
  );
  const metadataUri = await add(
    Buffer.from(JSON.stringify({ ...input, image })),
  );
  const original = process.env.XPMP_IPFS_GATEWAYS;
  t.after(() => {
    if (original === undefined) delete process.env.XPMP_IPFS_GATEWAYS;
    else process.env.XPMP_IPFS_GATEWAYS = original;
  });
  delete process.env.XPMP_IPFS_GATEWAYS;
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(new URL(url).origin);
    assert.equal(options.redirect, "error");
    if (url.startsWith("https://ipfs.filebase.io/"))
      return new Response("wrong CID");
    if (url.startsWith("https://oversize.example/"))
      return new Response(Buffer.alloc(65537));
    if (url.startsWith("https://ipfs.metaplex.com/"))
      return new Response(null, { status: 429 });
    if (url.startsWith("https://offline.example/")) throw Error("Timeout");
    return new Response(
      files.get(url.replace(new URL(url).origin, "https://ipfs.io")),
    );
  });
  await verifyMetadata({ ...input, metadataUri });
  const defaults = [
    "https://ipfs.metaplex.com",
    "https://ipfs.filebase.io",
    "https://gateway.pinata.cloud",
  ];
  assert.deepEqual(calls.splice(0), [...defaults, ...defaults]);
  process.env.XPMP_IPFS_GATEWAYS = "http://unsafe.example";
  await assert.rejects(
    verifyMetadata({ ...input, metadataUri }),
    /Invalid IPFS gateway/,
  );
  assert.equal(calls.length, 0);
  process.env.XPMP_IPFS_GATEWAYS = "https://offline.example";
  await assert.rejects(
    verifyMetadata({ ...input, metadataUri }),
    /IPFS unavailable/,
  );
  process.env.XPMP_IPFS_GATEWAYS = "https://oversize.example";
  await assert.rejects(
    verifyMetadata({ ...input, metadataUri }),
    /File too large/,
  );
  calls.length = 0;
  process.env.XPMP_IPFS_GATEWAYS =
    "https://offline.example,https://offline.example/,https://backup.example";
  await verifyMetadata({ ...input, metadataUri });
  const custom = ["https://offline.example", "https://backup.example"];
  assert.deepEqual(calls, [...custom, ...custom]);
  await assert.rejects(
    verifyMetadata({ ...input, name: "Other", metadataUri }),
    /Invalid metadata/,
  );
  files.set(
    image.replace("ipfs://", "https://ipfs.io/ipfs/"),
    Buffer.from("changed"),
  );
  await assert.rejects(
    verifyMetadata({ ...input, metadataUri }),
    /CID mismatch/,
  );
});

test("stage fresh JSON while reusing a verified image and dropping source platform fields", async (t) => {
  const bytes = Buffer.from(
    "89504e470d0a1a0a0000000d4948445200000040000000400802000000",
    "hex",
  );
  const uploaded = await prepareMetadata({
    ...input,
    imageBase64: bytes.toString("base64"),
  });
  assert.equal(uploaded.body.image.kind, "upload");
  const path = uploaded.document.image.split("/").at(-1);
  const doc = Buffer.from(
    JSON.stringify({
      ...input,
      description: "source",
      image: uploaded.document.image,
      createdOn: "https://pump.fun",
      twitter: "https://x.com/example",
    }),
  );
  let metadataUri;
  for await (const f of importer(
    [{ content: doc }],
    { put: async () => {} },
    { cidVersion: 1, rawLeaves: true },
  ))
    metadataUri = "ipfs://" + f.cid;
  const read = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/v2/metadata"))
      return Response.json({ status: "ok", uri: "https://untrusted.example/" });
    assert.equal(options.headers?.cookie, undefined);
    return new Response(url.endsWith(path) ? bytes : doc);
  });
  const prepared = await prepareMetadata({
    ...input,
    metadataUri,
    description: "new",
  });
  assert.deepEqual(prepared.body.image, { kind: "ipfs", path });
  assert.equal(prepared.document.description, "new");
  assert.equal(prepared.document.createdOn, "https://xpmp.fun");
  assert(!JSON.stringify(prepared).includes("pump.fun"));
  assert(!JSON.stringify(prepared).includes("twitter"));
  assert(!prepared.uri.endsWith(metadataUri.slice(7)));
  assert.deepEqual(
    await prepareMetadata({
      ...input,
      imageUri: "https://gateway.pinata.cloud/ipfs/" + path,
      description: "new",
    }),
    prepared,
  );
  assert.deepEqual(
    await prepareMetadata({
      ...input,
      imageUri: "ipfs://" + path,
      description: "new",
    }),
    prepared,
  );
  await assert.rejects(
    stageMetadata("test", prepared, "test-intent"),
    /CID mismatch/,
  );
  const count = read.mock.callCount();
  for (const imageUri of [
    "https://127.0.0.1/private",
    "https://example.com:1234/a",
    "https://example.com/ipfs/invalid/path",
  ])
    await assert.rejects(prepareMetadata({ ...input, imageUri }));
  await assert.rejects(
    prepareMetadata({ ...input, metadataUri, imageUri: "ipfs://" + path }),
    /Choose one/,
  );
  assert.equal(read.mock.callCount(), count);
});

test("login only accepts the exact wallet, site, mainnet and statement", () => {
  const wallet = PublicKey.default.toBase58(),
    issuedAt = Date.now(),
    expiresAt = issuedAt + 60000,
    nonce = "a".repeat(48);
  const message = [
    "xpmp.fun wants you to sign in with your Solana account:",
    wallet,
    "",
    "Sign in to XPMP. No transaction or token approval is requested.",
    "",
    "URI: https://xpmp.fun",
    "Version: 1",
    "Chain ID: solana:mainnet",
    "Nonce: " + nonce,
    "Issued At: " + new Date(issuedAt).toISOString(),
    "Expiration Time: " + new Date(expiresAt).toISOString(),
  ].join("\n");
  const challenge = { wallet, nonce, issuedAt, expiresAt, message };
  assert.equal(signInMessage(challenge, wallet), message);
  for (const other of [
    message + "\nApprove",
    message.replace("mainnet", "devnet"),
    message.replace("xpmp.fun", "example.org"),
  ])
    assert.throws(() =>
      signInMessage({ ...challenge, message: other }, wallet),
    );
  assert.throws(() => signInMessage(challenge, "different"));
});

test("vault previews reuse reservations and never claim without matching approval", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "xpmp-test-"));
  const original = { ...process.env };
  Object.assign(process.env, {
    HOME: dir,
    OWS_VAULT: dir,
    OWS_PAYER: "payer",
    OWS_TOKEN: "test",
    XPMP_APPROVAL: "",
  });
  delete process.env.XPMP_IPFS_GATEWAYS;
  t.after(() => {
    for (const k of Object.keys(process.env))
      if (!(k in original)) delete process.env[k];
    Object.assign(process.env, original);
    rmSync(dir, { recursive: true, force: true });
  });
  const check = (command) =>
    JSON.parse(
      execFileSync(process.execPath, ["apps/mcp/cli.js", command], {
        encoding: "utf8",
        timeout: 5000,
      }),
    );
  for (const command of ["status", "signin"])
    assert.deepEqual(check(command), { state: "wallet_required" });
  assert.equal(existsSync(join(dir, "wallets")), false);
  const wallet = createWallet("payer", "test", 12, dir).accounts.find((a) =>
    a.chainId.startsWith("solana:"),
  ).address;
  assert.deepEqual(check("status"), { state: "login_required", wallet });
  const address = "ff2NUMicx9PNUqdcJU2MWpXtgsedonJhrsGase4xpmp";
  const files = new Map();
  async function add(content) {
    for await (const f of importer(
      [{ content }],
      { put: async () => {} },
      { cidVersion: 1, rawLeaves: true },
    )) {
      files.set("/ipfs/" + f.cid, content);
      return "ipfs://" + f.cid;
    }
  }
  const image = await add(
    Buffer.from(
      "89504e470d0a1a0a0000000d4948445200000040000000400802000000",
      "hex",
    ),
  );
  const metadataUri = await add(
    Buffer.from(JSON.stringify({ ...input, image })),
  );
  const args = { ...input, metadataUri };
  const staged = await add(
    Buffer.from(
      JSON.stringify({
        ...input,
        description: "",
        image,
        showName: true,
        createdOn: "https://xpmp.fun",
        website: "https://xpmp.fun",
      }),
    ),
  );
  const candidate = {
    ...input,
    description: "",
    iconUrl: image.replace("ipfs://", "https://ipfs.io/ipfs/"),
  };
  const postId = "123";
  const candidateId = digest([postId, candidate]);
  const quick = { post: "https://x.com/example/status/123?s=20", candidateId };
  let changed = false;
  const stagedUri = staged.replace("ipfs://", "https://ipfs.io/ipfs/");
  const reservation = {
    address,
    claimToken: "x".repeat(32),
    reservationId: "d".repeat(32),
    expiresAt: new Date(Date.now() + 600000).toISOString(),
  };
  const configs = [
    {
      config,
      quoteMint: quote,
      feeClaimer: claimer,
      decimals: 6,
      supply: "1000000000",
      terms: { poolCreationFeeSol: "0" },
    },
  ];
  let revision = "6",
    identity = wallet,
    fail = false,
    registerFail = false;
  const writes = [];
  const session = "a".repeat(64);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, origin } = new URL(url);
    if (files.has(pathname)) {
      assert.equal(options.headers?.cookie, undefined);
      return new Response(files.get(pathname));
    }
    assert.equal(origin, "https://api.xpmp.fun");
    if (pathname.endsWith("/quick-launch/123")) {
      assert.equal(options.headers.cookie, undefined);
      return Response.json({
        status: "ok",
        postId,
        concepts: [{ ...candidate, candidateId, platform: "hidden" }],
      });
    }
    if (pathname.endsWith("/solana/config"))
      return Response.json({ status: "ok", configs });
    if (pathname.endsWith("/config/public"))
      return Response.json({
        launchPolicyRevision: revision,
        web: { dbc: { configs: [config] } },
      });
    if (pathname.endsWith("/vault"))
      return Response.json({ status: "ok", ttlSeconds: 600 });
    assert.equal(options.headers.cookie, "__Host-xpmp_session=" + session);
    if (pathname.endsWith("/auth/me"))
      return Response.json({ wallet: identity });
    const body = JSON.parse(options.body);
    if (pathname.endsWith("/v2/metadata")) {
      writes.push("metadata");
      assert.deepEqual(body.image, { kind: "ipfs", path: image.slice(7) });
      assert.equal(body.socials.website, "https://xpmp.fun");
      return Response.json({ status: "ok", uri: stagedUri });
    }
    if (pathname.endsWith("/metadata/register")) {
      writes.push("register");
      if (registerFail) throw Error("registration unavailable");
      assert.equal(body.uri, stagedUri);
      assert.equal(body.mint, address);
      assert.equal(body.blockhash, PublicKey.default.toBase58());
      return Response.json({ status: "ok", uri: stagedUri });
    }
    assert.equal(body.policyRevision, "6");
    assert.equal(body.config, config);
    const op = pathname.split("/").at(-1);
    writes.push(op);
    if (op === "prepare") {
      assert.equal(body.candidateId, candidateId);
      assert.equal(body.postId, postId);
      assert.equal(body.candidate, undefined);
      return Response.json({
        status: "ok",
        ...body,
        ...reservation,
        candidate: changed ? { ...candidate, name: "Other" } : candidate,
        uri: stagedUri,
        document: files.get(new URL(stagedUri).pathname).toString(),
      });
    }
    if (op === "reserve") {
      assert.equal(body.uri, stagedUri);
      return Response.json({ status: "ok", ...reservation });
    }
    assert.equal(body.claimToken, reservation.claimToken);
    if (op === "release") return Response.json({ status: "ok" });
    if (op === "claim")
      return Response.json({
        status: "ok",
        address,
        seed: Buffer.alloc(32).toString("base64"),
      });
    throw Error("Unexpected request");
  });
  const rpc = Connection.prototype;
  t.mock.method(
    rpc,
    "getGenesisHash",
    async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
  );
  t.mock.method(rpc, "getAccountInfo", async (key) =>
    key.toBase58() === config
      ? { owner: DYNAMIC_BONDING_CURVE_PROGRAM_ID }
      : null,
  );
  t.mock.method(rpc, "getLatestBlockhash", async () => ({
    blockhash: PublicKey.default.toBase58(),
  }));
  t.mock.method(rpc, "getBalance", async () => 50000000);
  t.mock.method(rpc, "simulateTransaction", async (tx, opts) => {
    assert.equal(opts.sigVerify, false);
    assert.equal(tx.signatures.length, 2);
    assert(tx.signatures.every((s) => s.every((b) => !b)));
    return {
      value: {
        err: fail ? "blocked" : null,
        accounts: [{ lamports: 35000000 }],
      },
    };
  });
  const sign = t.mock.method(ows, "signTransaction", () => ({
    signature: "11".repeat(64),
  }));
  const send = t.mock.method(rpc, "sendRawTransaction", async () => {
    throw Error("Unexpected broadcast");
  });
  const sdk = new DynamicBondingCurveClient(
    new Connection("https://rpc.invalid"),
    "confirmed",
  );
  t.mock.method(
    Object.getPrototypeOf(sdk.state),
    "getPoolConfigWithKind",
    async () => ({
      poolConfig: {
        quoteMint: new PublicKey(quote),
        feeClaimer: new PublicKey(claimer),
        poolCreationFee: { isZero: () => true },
      },
    }),
  );
  t.mock.method(
    Object.getPrototypeOf(sdk.creator),
    "createPool",
    async ({ payer, baseMint }) =>
      new Transaction().add(
        new TransactionInstruction({
          programId: DYNAMIC_BONDING_CURVE_PROGRAM_ID,
          keys: [payer, baseMint].map((pubkey) => ({
            pubkey,
            isWritable: true,
            isSigner: true,
          })),
        }),
      ),
  );
  assert.equal((await launch(args)).state, "login_required");
  const loginSign = t.mock.method(ows, "signMessage", () => ({
    signature: "00".repeat(64),
  }));
  const issuedAt = Date.now(),
    expiresAt = issuedAt + 60000,
    nonce = "b".repeat(48);
  const message = [
    "xpmp.fun wants you to sign in with your Solana account:",
    wallet,
    "",
    "Sign in to XPMP. No transaction or token approval is requested.",
    "",
    "URI: https://xpmp.fun",
    "Version: 1",
    "Chain ID: solana:mainnet",
    "Nonce: " + nonce,
    "Issued At: " + new Date(issuedAt).toISOString(),
    "Expiration Time: " + new Date(expiresAt).toISOString(),
  ].join("\n");
  const auth = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.origin, "https://xpmp.fun");
    if (url.endsWith("/auth/challenge"))
      return Response.json({ wallet, nonce, message, issuedAt, expiresAt });
    assert(url.endsWith("/auth/verify"));
    assert.equal(JSON.parse(options.body).nonce, nonce);
    return Response.json(
      { wallet },
      {
        headers: {
          "set-cookie":
            "__Host-xpmp_session=" + session + "; Path=/; Secure; HttpOnly",
        },
      },
    );
  });
  assert.equal(await signIn(), wallet);
  auth.mock.restore();
  assert.deepEqual(await sessionStatus(), { state: "signed_in", wallet });
  assert.equal(loginSign.mock.callCount(), 1);
  identity = "wrong";
  assert.equal((await launch(args)).state, "login_required");
  identity = wallet;
  revision = "a".repeat(64);
  await assert.rejects(launch(args), /ISSUANCE_CHANGED/);
  revision = "6";
  assert.equal(
    (await launch({ ...args, submit: true })).state,
    "preview_required",
  );
  assert.deepEqual(writes, []);
  fail = true;
  await assert.rejects(launch(args), /Simulation failed/);
  fail = false;
  assert.deepEqual(writes.splice(0), ["metadata", "reserve", "release"]);
  await assert.rejects(
    quickLaunch({ post: "https://x.com.fake/user/status/123" }),
  );
  assert.deepEqual(await quickLaunch({ post: quick.post }), {
    state: "candidates",
    postId,
    candidates: [{ candidateId, ...candidate }],
  });
  changed = true;
  await assert.rejects(quickLaunch(quick), /Invalid candidate/);
  changed = false;
  const plan = await quickLaunch(quick);
  const mode = (...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ["apps/mcp/cli.js", "wallet", "approval", ...args],
        { encoding: "utf8" },
      ),
    );
  assert.deepEqual(mode(), { wallet, mode: "prompt" });
  const confirmed = { ...quick, submit: true, approval: plan.approval };
  assert.equal(mode("digest").mode, "digest");
  assert.equal((await quickLaunch(confirmed)).state, "approval_required");
  assert.equal(mode("prompt").mode, "prompt");
  process.env.DISPLAY = ":1";
  let accept = false;
  let entered = "test";
  const prompt = t.mock.method(childProcess, "spawnSync", () => ({
    status: accept ? 0 : 1,
    stderr: Buffer.from("User canceled. (-128)"),
    stdout: Buffer.from(entered),
  }));
  syncBuiltinESMExports();
  t.after(() => {
    prompt.mock.restore();
    syncBuiltinESMExports();
  });
  assert.equal(
    (await quickLaunch({ ...confirmed, approval: "0".repeat(64) })).state,
    "approval_required",
  );
  process.env.XPMP_APPROVAL = "0".repeat(64);
  assert.equal((await quickLaunch(confirmed)).state, "approval_required");
  delete process.env.XPMP_APPROVAL;
  assert.equal(prompt.mock.callCount(), 0);
  assert.equal((await quickLaunch(confirmed)).state, "approval_not_confirmed");
  assert.equal(prompt.mock.callCount(), 1);
  assert.ok(
    prompt.mock.calls[0].arguments[1].join(" ").includes(plan.approval),
  );
  assert.equal(plan.state, "preview");
  assert.equal(plan.candidateId, candidateId);
  const stagedDocument = JSON.parse(files.get(new URL(stagedUri).pathname));
  assert.deepEqual(plan.metadata, stagedDocument);
  assert.equal(plan.onchainUri, stagedUri);
  assert(!JSON.stringify(plan).includes(reservation.claimToken));
  assert.deepEqual(await quickLaunch({ ...quick, post: postId }), plan);
  assert.equal(
    (await quickLaunch({ ...quick, submit: true })).state,
    "approval_required",
  );
  assert.equal(
    (await quickLaunch({ ...quick, cancel: true })).state,
    "released",
  );
  assert.deepEqual(writes.splice(0), [
    "prepare",
    "release",
    "prepare",
    "release",
  ]);
  const preview = await launch(args);
  assert.equal(preview.mint, address);
  assert.equal(preview.metadataUri, staged);
  assert.deepEqual(preview.metadata, stagedDocument);
  assert.equal(preview.onchainUri, stagedUri);
  assert.equal(preview.estimatedLamports, 15000000);
  assert(!JSON.stringify(preview).includes(reservation.claimToken));
  assert.deepEqual(await launch(args), preview);
  assert.equal(
    (await launch({ ...args, submit: true })).state,
    "approval_required",
  );
  assert.deepEqual(writes.splice(0), ["metadata", "reserve"]);
  revision = "7";
  assert.equal((await launch(args)).state, "policy_changed");
  revision = "6";
  assert.equal((await launch({ ...args, cancel: true })).state, "released");
  assert.deepEqual(writes.splice(0), ["release"]);
  assert.throws(() =>
    validateReservation({
      ...reservation,
      policyRevision: "6",
      address: wallet,
    }),
  );
  await withReservation(wallet, args, async (store) => {
    store.save({
      ...reservation,
      policyRevision: "6",
      expiresAt: new Date(0).toISOString(),
    });
    assert.equal((await launch(args)).state, "launch_busy");
  });
  assert.equal(
    (await launch({ ...args, submit: true })).state,
    "preview_required",
  );
  const next = await launch(args);
  process.env.XPMP_APPROVAL = next.approval;
  const result = await launch({ ...args, submit: true });
  assert.equal(result.state, "signing_unknown");
  assert.equal(
    (await launch({ ...args, submit: true })).state,
    "signing_unknown",
  );
  assert.deepEqual(writes, ["metadata", "reserve", "claim"]);
  assert.equal(send.mock.callCount(), 0);
  const receipt = join(localDir(), "launches", address + ".json");
  const raw = readFileSync(receipt, "utf8");
  assert(!raw.includes(reservation.claimToken));
  assert(!raw.includes("seed"));
  assert.equal(digest(JSON.parse(raw).plan), next.approval);
  assert.equal(sign.mock.callCount(), 0);
  assert.equal(loginSign.mock.callCount(), 1);
  rmSync(receipt);
  t.mock.method(Keypair, "fromSeed", () => ({
    publicKey: new PublicKey(address),
    secretKey: new Uint8Array(64),
  }));
  const partial = t.mock.method(Transaction.prototype, "partialSign", () => {});
  t.mock.method(Transaction.prototype, "serialize", () =>
    Buffer.from("fixture"),
  );
  registerFail = true;
  delete process.env.XPMP_APPROVAL;
  accept = true;
  assert.equal(
    walletAutoSign({ action: "enable", durationMinutes: 30 }).state,
    "active",
  );
  const key = new PublicKey(wallet);
  setExecution(key, {
    maxLaunchLamports: 15000000,
    remainingLaunches: 1,
    remainingLamports: null,
  });
  const { executionId } = autoStatus(key).autoExecute;
  assert.equal(
    (await launch({ ...args, submit: true, approval: next.approval })).state,
    "execution_blocked",
  );
  assert.equal(
    (
      await launch({
        ...args,
        submit: true,
        approval: next.approval,
        executionId,
      })
    ).state,
    "registration_failed",
  );
  assert.ok(
    sign.mock.calls[0].arguments[3] === autoToken(new PublicKey(wallet)),
  );
  assert.equal(prompt.mock.callCount(), 2);
  const change = { action: "enable", durationMinutes: 60 };
  entered = "wrong-password";
  const failure = walletAutoSign(change);
  assert.equal(failure.state, "invalid_passphrase");
  assert.ok(!JSON.stringify(failure).includes(entered));
  assert.equal(ows.listPolicies(dir).length, 1);
  assert.equal(ows.listApiKeys(dir).length, 1);
  accept = false;
  assert.equal(walletAutoSign(change).state, "authorization_canceled");
  assert.equal(walletAutoSign({ action: "status" }).durationMinutes, 30);
  accept = true;
  entered = "test";
  assert.equal(autoStatus(key).autoExecute.remainingLaunches, 0);
  assert.equal(walletAutoSign({ action: "disable" }).state, "inactive");
  assert.equal(autoStatus(key).state, "inactive");
  assert.equal((await status(next)).state, "registration_failed");
  assert.equal(send.mock.callCount(), 0);
  rmSync(receipt);
  registerFail = false;
  partial.mock.resetCalls();
  sign.mock.resetCalls();
  const uncertain = await launch({
    ...args,
    submit: true,
    approval: next.approval,
  });
  assert.equal(prompt.mock.callCount(), 5);
  assert.equal(uncertain.state, "unknown");
  assert.deepEqual(writes.slice(-2), ["claim", "register"]);
  assert.equal(partial.mock.callCount(), 1);
  assert.equal(sign.mock.callCount(), 1);
  assert.equal(send.mock.callCount(), 1);
  assert.equal(
    JSON.parse(readFileSync(receipt, "utf8")).signature,
    uncertain.signature,
  );
  let confirmationStatus = "confirmed";
  let err = null;
  t.mock.method(rpc, "getSignatureStatuses", async () => ({
    value: [{ confirmationStatus, err }],
  }));
  const pending = await launch({ ...args, submit: true });
  assert.equal(pending.state, "pending");
  assert.equal(pending.tokenUrl, undefined);
  confirmationStatus = "finalized";
  const finalized = await status(result);
  assert.equal(finalized.state, "finalized");
  assert.equal(finalized.tokenUrl, "https://xpmp.fun/token/" + address);
  err = { InstructionError: [0, "InvalidArgument"] };
  const failed = await status(result);
  assert.equal(failed.state, "failed");
  assert.equal(failed.tokenUrl, undefined);
  assert.equal(send.mock.callCount(), 1);
});
