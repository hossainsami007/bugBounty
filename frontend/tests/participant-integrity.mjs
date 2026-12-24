// Run from frontend. All databases belong to the harness's new temporary container.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { Wallet } from "ethers";
import pg from "pg";
import { setTimeout as delay } from "node:timers/promises";
import { withOrderServer } from "./order-server.mjs";

const files = readdirSync("../database/migrations").filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();
const scripts = files.map(name => readFileSync("../database/migrations/" + name, "utf8"));
const local = readFileSync("../database/local-setup/002_offchain_authorization_fixed.sql", "utf8");
assert.deepEqual(files.slice(0, 11).map(f => Number(f.slice(0, 3))), Array.from({ length: 11 }, (_, i) => i + 1));
const repair = scripts[10];
const synthetic = "0x" + "ab".repeat(20);
const variant = "0x" + "AB".repeat(20);
const insert = "INSERT INTO participants(wallet_address,participant_type,active,verified) VALUES ($1,2,true,true)";

async function checkIndex(client) {
  const result = await client.query(`SELECT t.relname AS owner, i.indisunique, i.indisvalid,
      i.indpred IS NULL AS unconditional, pg_get_indexdef(i.indexrelid, 1, true) AS expression
    FROM pg_index i JOIN pg_class t ON i.indrelid=t.oid
    WHERE i.indexrelid='public.participants_offchain_unique_wallet'::regclass`);
  assert.equal(result.rowCount, 1);
  const index = result.rows[0];
  assert.equal(index.owner, "participants");
  assert(index.indisunique && index.indisvalid && index.unconditional);
  assert.match(index.expression, /^lower\(.*wallet_address.*\)$/);
  await client.query(insert, [synthetic]);
  await assert.rejects(client.query(insert, [variant]), { code: "23505", constraint: "participants_offchain_unique_wallet" });
  await client.query(repair);
}

async function initialize(db) {
  // Isolate public-schema renames in separate databases on this exact container.
  for (const name of ["legacy", "corrected", "conflicts", "collision"]) {
    await db.query("CREATE DATABASE " + name);
    const url = new URL(db.options.connectionString);
    assert.equal(url.hostname, "127.0.0.1");
    url.pathname = "/" + name;
    const client = new pg.Client({ connectionString: url.href });
    await client.connect();
    try {
      await client.query(scripts[0]);
      await client.query(`INSERT INTO participants
        (chain_id,registry_address,wallet_address,participant_type,organization_id,registered_at,registration_tx_hash,block_number)
        VALUES (2026,'registry',$1,1,'synthetic',NOW(),'synthetic',1)`, ["0x" + "cd".repeat(20)]);
      await client.query(name === "corrected" ? local : scripts[1]);
      for (const script of scripts.slice(2, 10)) await client.query(script);
      const original = (await client.query(`SELECT c.relname AS owner FROM pg_index i
        JOIN pg_class c ON c.oid=i.indrelid WHERE i.indexrelid='public.participants_unique_wallet'::regclass`)).rows[0];
      assert.equal(original.owner, "participants_onchain_legacy");
      if (name === "conflicts") {
        await client.query(insert, [synthetic]);
        await client.query(insert, [variant]);
        const before = (await client.query("SELECT * FROM participants ORDER BY id")).rows;
        assert.equal(before.length, 3);
        await assert.rejects(client.query(repair), { code: "23505", message: /1 conflicting participant group/ });
        await client.query("ROLLBACK");
        assert.deepEqual((await client.query("SELECT * FROM participants ORDER BY id")).rows, before);
        assert.equal((await client.query("SELECT to_regclass('public.participants_offchain_unique_wallet') AS idx")).rows[0].idx, null);
      } else if (name === "collision") {
        await client.query("CREATE INDEX participants_offchain_unique_wallet ON participants (wallet_address)");
        await assert.rejects(client.query(repair), { code: "P0001" });
        await client.query("ROLLBACK");
      } else {
        const prior = (await client.query("SELECT to_regclass('public.participants_offchain_unique_wallet') AS idx")).rows[0].idx;
        assert.equal(Boolean(prior), name === "corrected");
        await client.query(repair);
        await checkIndex(client);
        const accounts = (await client.query(`SELECT count(*)::int AS n FROM participants p
          JOIN participants_onchain_legacy l ON l.wallet_address=p.wallet_address WHERE p.verified`)).rows[0];
        assert.equal(accounts.n, 1);
      }
      console.log("PASS migration path", name);
    } finally {
      await client.end();
    }
  }
  for (const script of scripts.slice(0, 11)) await db.query(script);
  await checkIndex(db);
  // Distinct clients overlap: the second insert must wait for the first commit.
  const first = await db.connect();
  const second = await db.connect();
  try {
    const address = "0x" + "ea".repeat(20);
    await first.query("BEGIN");
    await first.query(insert, [address]);
    const rejected = assert.rejects(second.query(insert, [address.toUpperCase()]), { code: "23505" });
    let blocked = false;
    for (let attempt = 0; attempt < 100 && !blocked; attempt++) {
      const { rows } = await db.query(
        "SELECT $1::int = ANY(pg_blocking_pids($2)) AS blocked", [first.processID, second.processID]);
      blocked = rows[0].blocked;
      if (!blocked) await delay(20);
    }
    await first.query("COMMIT");
    await rejected;
    assert.equal(blocked, true);
    assert.equal((await db.query("SELECT id FROM participants WHERE lower(wallet_address)=lower($1)", [address])).rowCount, 1);
  } finally {
    first.release(true);
    second.release(true);
  }
  console.log("PASS fresh 001–011, current index ownership, case folding and two independent writers");
}

await withOrderServer(async ({ db, base, request, session }) => {
  const post = async (path, body) => {
    const response = await fetch(base + "/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    return { status: response.status, json: await response.json(), cookie: response.headers.get("set-cookie") };
  };
  async function page(path, token) {
    const res = await fetch(base + path, {
      redirect: "manual", cache: "no-store", headers: token ? { Cookie: "bugbounty_session=" + token } : {},
    });
    const html = await res.text();
    return { status: res.status, location: res.headers.get("location"), html };
  }
  async function destination(path, token, expected) {
    const res = await page(path, token);
    // Next.js can stream a redirect in the HTML when a Suspense boundary is active.
    const target = res.location ?? res.html.match(/http-equiv="refresh" content="[^"]*?url=([^"]+)"/i)?.[1];
    assert.ok(target && new URL(target, base).pathname === expected, path + " did not redirect to " + expected);
  }
  const root = await page("/");
  assert.equal(root.status, 200);
  assert.match(root.html, /Sign in with MetaMask/);
  assert.match(root.html, /Wait for approval/);
  assert.doesNotMatch(root.html, /Bug Hunter|HunterBase|THESIS TEST BUYER/i);
  await destination("/supply-chain/buyer/dashboard", null, "/");
  const buyerWallet = Wallet.createRandom();
  const supplierWallet = Wallet.createRandom();
  const company = { walletAddress: buyerWallet.address, companyName: "Synthetic Buyer",
    contactPersonName: "Test Contact", email: "buyer@example.test" };
  const supplier = { walletAddress: supplierWallet.address, username: "TestSupplier", email: "supplier@example.test" };
  async function registration(role, wallet, body) {
    const challenge = await post(role + "/register/challenge", body);
    assert.equal(challenge.status, 201, role + " registration challenge");
    const challengeId = challenge.json.challenge?.id ?? challenge.json.challengeId;
    const signature = await wallet.signMessage(challenge.json.challenge?.message ?? challenge.json.challengeMessage);
    return () => post(role + "/register/verify", { ...body, challengeId, signature, active: true, verified: true });
  }
  assert.equal((await post("auth/challenge", company)).status, 404);
  assert.equal((await post("tester/auth/challenge", supplier)).status, 404);
  const registerCompany = await registration("company", buyerWallet, company);
  const registered = await registerCompany();
  assert.equal(registered.status, 201);
  assert.equal(registered.json.participant.verified, false);
  const buyerId = registered.json.participant.id;
  const registerSupplier = await registration("tester", supplierWallet, supplier);
  const account = await registerSupplier();
  assert.equal(account.status, 201);
  const supplierId = account.json.participant.id;
  assert.equal(account.json.participant.verified, false);
  assert.equal((await post("tester/register/challenge", supplier)).status, 409);
  await destination("/supply-chain/supplier/register", await session(supplierId, supplierWallet.address, "tester"), "/");
  assert.equal((await post("tester/auth/challenge", supplier)).status, 403);
  assert.equal((await post("tester/auth/challenge", company)).json.code, "ROLE_MISMATCH");
  assert.equal((await post("auth/challenge", supplier)).json.code, "ROLE_MISMATCH");
  assert.equal((await db.query("SELECT id FROM participants WHERE id IN ($1,$2) AND (verified OR verified_at IS NOT NULL)", [buyerId,supplierId])).rowCount, 0);
  await request(await session(supplierId, supplierWallet.address, "tester"),
    { supplierName: "Pending", productCategory: "Parts", availableCapacity: 1 }, 403, "/api/supply-chain/suppliers");
  const duplicate = await post("company/register/challenge", { ...company, walletAddress: supplierWallet.address.toLowerCase() });
  assert.equal(duplicate.status, 409);
  const racing = Wallet.createRandom();
  const race = await Promise.all([1, 2].map(i => registration("tester", racing,
    { walletAddress: racing.address, username: "Race" + i, email: "race" + i + "@example.test" })));
  const results = await Promise.all(race.map(verify => verify()));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
  assert.equal((await db.query("SELECT id FROM participants WHERE lower(wallet_address)=lower($1)", [racing.address])).rowCount, 1);
  console.log("PASS signed company/tester registration, duplicate and concurrent registration");

  const pending = await post("auth/challenge", { walletAddress: buyerWallet.address });
  assert.equal(pending.status, 403);
  const approve = (wallet, flag, expected) => {
    const url = new URL(db.options.connectionString);
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.pathname, "/postgres");
    const run = spawnSync(process.execPath, ["-r", "ts-node/register/transpile-only",
      "scripts/admin/verifyCompany.ts", wallet.address, ...(flag ? [flag] : [])], {
      cwd: resolve(".."), timeout: 15000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
        DATABASE_URL: url.href, DOTENV_CONFIG_PATH: resolve("../.synthetic-no-env-file") },
    });
    assert.equal(run.status, expected, "Operator approval command");
  };
  approve(buyerWallet, "--supplier", 1);
  approve(supplierWallet, undefined, 1);
  await db.query("UPDATE participants SET active=false WHERE id=$1",[supplierId]);
  assert.equal((await post("tester/auth/challenge", supplier)).json.code, "TESTER_INACTIVE");
  approve(supplierWallet, "--supplier", 1);
  await db.query("UPDATE participants SET active=true WHERE id=$1",[supplierId]);
  assert.equal((await db.query("SELECT id FROM participants WHERE id IN ($1,$2) AND verified", [buyerId,supplierId])).rowCount,0);
  approve(buyerWallet, undefined, 0);
  approve(supplierWallet, "--supplier", 0);
  const approved = await db.query("SELECT id FROM participants WHERE id IN ($1,$2) AND verified AND verified_at IS NOT NULL", [buyerId,supplierId]);
  assert.equal(approved.rowCount, 2);
  console.log("PASS unregistered, pending, injected approval flags, inactive, cross-role denial and operator approval");
  // Challenge creation alone must never freeze authorization.
  for (const [prefix, signer, participant, column] of [
    ["auth", buyerWallet, buyerId, "active"],
    ["tester/auth", supplierWallet, supplierId, "verified"],
  ]) {
    const walletAddress = signer.address;
    const { json } = await post(prefix + "/challenge", { walletAddress });
    const signature = await signer.signMessage(json.challenge.message);
    const update = "UPDATE participants SET " + column + "=$1 WHERE id=$2";
    await db.query(update,[false, participant]);
    const denied = await post(prefix + "/verify", { challengeId: json.challenge.id, walletAddress, signature });
    assert.equal(denied.status, 403);
    assert.ok(!denied.cookie);
    await db.query(update,[true, participant]);
  }
  console.log("PASS disabled or revoked between signed challenge and verification");
  async function login(prefix, signer) {
    const walletAddress = signer.address;
    const { json, status } = await post(prefix + "/challenge", { walletAddress });
    assert.equal(status, prefix === "auth" ? 201 : 200);
    const body = { challengeId: json.challenge.id, walletAddress, signature: await signer.signMessage(json.challenge.message) };
    const verified = await post(prefix + "/verify", body);
    assert.equal(verified.status, 200);
    assert(verified.cookie?.includes("HttpOnly"));
    const replay = await post(prefix + "/verify", body);
    assert.equal(replay.status, 409);
    return verified.cookie.split(";")[0].split("=")[1];
  }
  const buyer = await login("auth", buyerWallet);
  const alpha = await login("tester/auth", supplierWallet);
  const buyerHome = "/supply-chain/buyer/dashboard";
  const supplierHome = "/supply-chain/supplier/dashboard";
  const setup = "/supply-chain/supplier/register";
  await destination("/", buyer, buyerHome);
  await destination("/", alpha, setup);
  await destination("/supply-chain", buyer, buyerHome);
  await destination(buyerHome, alpha, setup);
  await destination(supplierHome, buyer, buyerHome);
  await destination(supplierHome, alpha, setup);
  await destination(setup, buyer, buyerHome);
  const onboarding = await page(setup, alpha);
  assert.match(onboarding.html, /Complete your supplier profile/);
  assert.doesNotMatch(onboarding.html, /Thesis Test Supplier|Synthetic Buyer/);
  const buyerHtml = (await page(buyerHome, buyer)).html;
  assert.match(buyerHtml, /Synthetic Buyer/);
  assert.match(buyerHtml, /Supplier ranking/);
  assert.match(buyerHtml, /Buyer dashboard/);
  assert.match(buyerHtml, /Sign out/);
  assert.match(buyerHtml, /Refresh orders/);
  assert.doesNotMatch(buyerHtml, /TestSupplier|company\/dashboard|HunterBase/i);
  assert.match((await page("/", await session(buyerId, buyerWallet.address, "company", -1))).html, /Sign in with MetaMask/);
  for (const [path, token, participant, address, role] of [
    ["/api/auth/me", buyer, buyerId, buyerWallet.address, "company"],
    ["/api/tester/auth/me", alpha, supplierId, supplierWallet.address, "tester"],
  ]) {
    await request(token, undefined, 200, path);
    await request(await session(participant, address, role, null), undefined, 401, path);
    await request(await session(participant, address, role, -1), undefined, 401, path);
  }
  const profilePath = "/api/supply-chain/suppliers";
  const orderPath = "/api/supply-chain/orders";
  const buyerPath = "/api/supply-chain/buyer/orders";
  const supplierPath = "/api/supply-chain/supplier/orders";
  const form = { supplierName: "Synthetic Supply", productCategory: "Parts", availableCapacity: 100 };
  const order = { supplierId: 1, productName: "Synthetic order", quantity: 1, expectedDeliveryDate: "2099-01-01" };
  const cases = [
    [buyerId, buyerWallet.address, "company", orderPath, order, alpha, buyerPath],
    [supplierId, supplierWallet.address, "tester", profilePath, form, buyer, supplierPath],
  ];
  for (const [participant, address, role, path, body, wrongRole, readPath] of cases) {
    const valid = await session(participant, address, role);
    const parts = valid.split(".");
    parts[2] = (parts[2][0] === "a" ? "b" : "a") + parts[2].slice(1);
    const invalid = [[null, 401], [parts.join("."), 401], [wrongRole, 403],
      [await session(participant, address, role, null), 401],
      [await session(participant, address, role, -1), 401],
      [await session(participant, address, "admin"), 403],
      [await session(participant, racing.address, role), 403],
      [await session(participant, "invalid-wallet", role), 403],
      [await session("999999", address, role), 403]];
    for (const id of ["", "0", "01", "-1", "1.5", "9223372036854775808", 1, null]) {
      invalid.push([await session(id, address, role), 403]);
    }
    for (const [token, expected] of invalid) {
      await request(token, body, expected, path);
      await request(token, undefined, expected, readPath);
    }
    for (const [active, verified] of [[false,true],[true,false]]) {
      await db.query("UPDATE participants SET active=$2, verified=$3 WHERE id=$1", [participant, active, verified]);
      await destination(role === "company" ? buyerHome : setup, valid, "/");
      await request(valid, body, 403, path);
      await request(valid, undefined, 403, readPath);
    }
    await db.query("UPDATE participants SET active=true,verified=true WHERE id=$1", [participant]);
  }
  assert.equal((await db.query("SELECT count(*)::int AS n FROM supplier_profiles")).rows[0].n, 0);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM purchase_orders")).rows[0].n, 0);
  console.log("PASS rejected signatures, missing/expired exp, invalid IDs, roles, wallets and disabled accounts");
  await request(alpha, form, 201, profilePath);
  await destination("/", alpha, supplierHome);
  await destination(setup, alpha, supplierHome);
  await destination(buyerHome, alpha, supplierHome);
  const supplierHtml = (await page(supplierHome, alpha)).html;
  assert.match(supplierHtml, /TestSupplier/);
  assert.match(supplierHtml, /Synthetic Supply/);
  assert.match(supplierHtml, /Supplier reputation/);
  assert.match(supplierHtml, /Supplier dashboard/);
  assert.match(supplierHtml, /Refresh orders and reputation/);
  assert.match(supplierHtml, /Maximum units per order/);
  assert.doesNotMatch(supplierHtml, /Synthetic Buyer|company\/dashboard|HunterBase/i);
  assert.match((await page("/supply-chain/buyer/orders/create", buyer)).html, /Choose a supplier/);
  assert.doesNotMatch((await page("/supply-chain/buyer/orders/create", buyer)).html, /THESIS TEST BUYER/);
  const logout = await fetch(base + "/api/auth/logout", {
    method: "POST", headers: { Cookie: "bugbounty_session=" + buyer },
  });
  assert.equal(logout.status, 200);
  assert.ok(logout.headers.get("set-cookie")?.includes("Max-Age=0"));
  await destination(buyerHome, null, "/");

  console.log("PASS landing, role redirects, profile onboarding, scoped dashboard HTML, order navigation and logout cookie");
  await request(await session(supplierId, supplierWallet.address.toLowerCase(), "bug_hunter"), form, 409, profilePath);
  const { order: created } = await request(buyer, order, 201, orderPath);
  assert.equal(created.buyer_id, buyerId);
  approve(racing, "--supplier", 0);
  const intruder = await session((await db.query("SELECT id FROM participants WHERE wallet_address=lower($1)", [racing.address])).rows[0].id,
    racing.address, "tester");
  await request(intruder, { ...form, supplierName: "Other supplier" }, 201, profilePath);
  await request(intruder, { orderId: created.id, action: "accept" }, 404);
  for (const action of ["accept","deliver"]) await request(alpha, { orderId: created.id, action }, 200);
  const delivered = await request(buyer, { orderId: created.id, action: "verify", deliveryOnTime: true,
    qualityAccepted: true, quantityAccepted: true }, 200, buyerPath);
  const mine = (await request(alpha, undefined, 200, supplierPath)).orders;
  const theirs = (await request(intruder, undefined, 200, supplierPath)).orders;
  assert.deepEqual(mine.map(o => o.id), [created.id]);
  assert.deepEqual(theirs, []);
  assert.equal(mine[0].status, "completed");
  const ownReputation = await request(intruder, undefined, 200, "/api/supply-chain/supplier/reputation");
  assert.deepEqual(ownReputation.history, []);
  assert.equal(ownReputation.eligible_unbatched, 0);
  const otherHtml = (await page(supplierHome, intruder)).html;
  assert.match(otherHtml, /Other supplier/);
  assert.doesNotMatch(otherHtml, /Synthetic Supply|TestSupplier/);
  assert.equal(delivered.order.status, "completed");
  assert.equal(delivered.order.performance_score, "100.00");
  console.log("PASS wallet login, one-use challenges, both supplier roles, ownership and authenticated procurement");
}, undefined, initialize);
