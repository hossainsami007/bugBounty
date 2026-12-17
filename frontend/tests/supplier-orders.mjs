// Run from frontend with Docker available and the Next dev server stopped.
// Only the new disposable PostgreSQL container receives test data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { SignJWT } from "jose";
import next from "next";
import pg from "pg";

const secret = randomBytes(32).toString("hex");
const password = randomBytes(24).toString("hex");
function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
}

const container = docker("run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data",
  "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
let app, server, db;
try {
  const port = docker("port", container, "5432/tcp").split(":").pop();
  process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
  process.env.AUTH_SESSION_SECRET = secret;
  process.env.NEXT_TELEMETRY_DISABLED = "1";
  db = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2000 });
  for (let attempt = 0; ; attempt++) {
    try {
      await db.query("SELECT 1");
      break;
    } catch (error) {
      if (attempt >= 40) throw error;
      await delay(500);
    }
  }
  await db.query(`
    CREATE TABLE participants (
      id bigint PRIMARY KEY, wallet_address text, participant_type integer,
      active boolean, verified boolean
    );
    INSERT INTO participants VALUES
      (10,'Buyer',1,true,true), (20,'Alpha',2,true,true),
      (30,'Beta',2,true,true), (40,'Gamma',2,true,true);
  `);
  await db.query(readFileSync("../database/migrations/008_supply_chain_schema.sql", "utf8"));

  app = next({ dev: true, webpack: true, hostname: "127.0.0.1" });
  await app.prepare();
  server = createServer(app.getRequestHandler());
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const path = "/api/supply-chain/supplier/orders";
  async function session(participantId, walletAddress, role = "bug_hunter", expiry = "5m") {
    return new SignJWT({ participantId, walletAddress, role })
      .setProtectedHeader({ alg: "HS256" }).setExpirationTime(expiry)
      .sign(new TextEncoder().encode(secret));
  }
  const buyer = await session("10", "buyer", "company");
  const alpha = await session("20", "alpha");
  const beta = await session("30", "beta", "tester");

  async function request(token, body, expected, url = path) {
    const response = await fetch(base + url, {
      method: !body ? "GET" : url === path ? "PATCH" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token && { Cookie: "bugbounty_session=" + token }),
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, expected, url + " returned " + response.status);
    const result = await response.json();
    assert.equal(result.success, expected < 300);
    return result;
  }
  for (const token of [alpha, beta]) {
    await request(token, {
      supplierName: "Test supplier", productCategory: "Test", availableCapacity: 10,
    }, 201, "/api/supply-chain/suppliers");
    assert.deepEqual((await request(token, undefined, 200)).orders, []);
  }
  for (const supplierId of [1, 2]) {
    await request(buyer, {
      supplierId, productName: "Test product", quantity: 2,
      expectedDeliveryDate: "2099-01-01",
    }, 201, "/api/supply-chain/orders");
  }
  const list = async token => (await request(token, undefined, 200)).orders;
  assert.deepEqual((await list(alpha)).map(o => o.id), ["1"]);
  assert.deepEqual((await list(beta)).map(o => o.id), ["2"]);
  console.log("PASS registration, empty lists, buyer creation, supplier isolation");

  const accept = { orderId: "1", action: "accept" };
  const deliver = { orderId: "1", action: "deliver" };
  for (const [token, status] of [
    [null, 401], ["invalid", 401], [await session("20", "alpha", "tester", -1), 401],
    [buyer, 403], [await session("20", "beta"), 403],
    [await session("40", "gamma"), 403], [await session("10", "buyer"), 403],
  ]) {
    await request(token, undefined, status);
    await request(token, accept, status);
  }
  for (const flags of ["active = false", "active = true, verified = false"]) {
    await db.query("UPDATE participants SET " + flags + " WHERE id = 20");
    await request(alpha, undefined, 403);
    await request(alpha, accept, 403);
  }
  await db.query("UPDATE participants SET verified = true WHERE id = 20");
  assert.deepEqual(await request(beta, accept, 404),
    await request(beta, { ...accept, orderId: "999" }, 404));
  await request(alpha, { ...accept, supplierId: 2 }, 400);
  await request(alpha, { ...accept, orderId: "9223372036854775808" }, 400);
  await request(alpha, deliver, 409);
  assert.equal((await list(alpha))[0].status, "created");
  console.log("PASS session, eligibility, ownership, input and skipped-step checks");

  for (const [body, status] of [[accept, "accepted"], [deliver, "delivered"]]) {
    await request(beta, body, 404);
    const race = await Promise.all([1, 2].map(() => fetch(base + path, {
      method: "PATCH",
      headers: { Cookie: "bugbounty_session=" + alpha, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    assert.equal((await race.find(r => r.ok).json()).order.status, status);
    await request(alpha, body, 409);
    assert.equal((await list(alpha))[0].status, status);
    console.log("PASS", status, "with one concurrent winner and duplicate rejection");
  }
  await request(alpha, accept, 409);
  await request(alpha, { ...accept, action: "complete" }, 400);
  await request(alpha, { ...deliver, status: "completed" }, 400);
  assert.equal((await list(alpha))[0].status, "delivered");
  assert.equal((await list(beta))[0].status, "created");
  console.log("PASS completion blocked and other supplier unchanged");
  for (const status of ["completed", "cancelled"]) {
    await db.query("UPDATE purchase_orders SET status = $1 WHERE id = 1", [status]);
    await request(alpha, accept, 409);
    await request(alpha, deliver, 409);
    assert.equal((await list(alpha))[0].status, status);
  }
  console.log("PASS completed and cancelled fixtures remain read-only");
} catch (error) {
  console.error(error.message.replaceAll(password, "[redacted]"));
  process.exitCode = 1;
} finally {
  server?.close();
  await db?.end();
  try {
    await app?.close();
    // Next may load the route pool in a separate JS context. Allow its
    // configured 10-second idle timeout to close any remaining connections.
    await globalThis.postgresPool?.end();
    await delay(11000);
  } finally {
    docker("stop", container);
  }
}
process.exit(process.exitCode ?? 0);
