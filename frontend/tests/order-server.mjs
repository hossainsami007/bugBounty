// Run from frontend with Docker available and the Next dev server stopped.
// Only the new disposable PostgreSQL container receives test data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { SignJWT } from "jose";
import next from "next";
import pg from "pg";

const secret = randomBytes(32).toString("hex");
const password = randomBytes(24).toString("hex");
const fixtures = new Map(["buyer", "alpha", "beta", "gamma", "other", "inactive", "pending", "wrong", "missing"]
  .map((label, i) => [label, "0x" + (i + 10).toString(16).padStart(2, "0").repeat(20)]));
const wallet = label => fixtures.get(label.toLowerCase()) ?? label;

// The shared harness accepts fixture names in both signed sessions and direct
// ranking lookups. Bind them to the same synthetic address, leaving SQL intact.
class FixtureClient extends pg.Client {
  query(sql, values, callback) {
    if (typeof sql === "string" && sql.includes("LOWER(wallet_address) = LOWER($2)") &&
        Array.isArray(values) && typeof values[1] === "string" && fixtures.has(values[1])) {
      values = [...values];
      values[1] = wallet(values[1]);
    }
    return super.query(sql, values, callback);
  }
}
function docker(...args) {
  return execFileSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
}

export async function withOrderServer(run, beforeAuditMigration, initialize) {
  const container = docker("run", "--rm", "--pull=never", "-d", "--tmpfs", "/var/lib/postgresql/data",
    "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
  let app, server, db;
  try {
    const port = docker("port", container, "5432/tcp").split(":").pop();
    process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    process.env.AUTH_SESSION_SECRET = secret;
    process.env.PROCUREMENT_DATASET_NAMESPACE = "synthetic-test-v1";
    process.env.NEXT_TELEMETRY_DISABLED = "1";
    db = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2000,
      Client: initialize ? pg.Client : FixtureClient });
    for (let attempt = 0; ; attempt++) {
      try {
        await db.query("SELECT 1");
        break;
      } catch (error) {
        if (attempt >= 40) throw error;
        await delay(500);
      }
    }
    if (initialize) {
      await initialize(db);
    } else {
      await db.query(`
      CREATE TABLE participants (
        id bigint PRIMARY KEY, wallet_address text, participant_type integer,
        active boolean, verified boolean, company_name text, display_name text
      );
    `);
      await db.query(`INSERT INTO participants VALUES
        (10,$1,1,true,true), (20,$2,2,true,true), (30,$3,2,true,true), (40,$4,2,true,true)`,
      ["buyer", "alpha", "beta", "gamma"].map(wallet));
      await db.query(readFileSync("../database/migrations/008_supply_chain_schema.sql", "utf8"));
      await beforeAuditMigration?.(db);
      await db.query(readFileSync("../database/migrations/009_procurement_audit_outbox.sql", "utf8"));
    }

    await db.query(readFileSync("../database/migrations/012_procurement_lifecycle.sql", "utf8"));

    app = next({ dev: true, webpack: true, hostname: "127.0.0.1" });
    await app.prepare();
    server = createServer(app.getRequestHandler());
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const path = "/api/supply-chain/supplier/orders";
    async function session(participantId, walletAddress, role = "bug_hunter", expiry = "5m") {
      const jwt = new SignJWT({ participantId, walletAddress: typeof walletAddress === "string" ? wallet(walletAddress) : walletAddress, role })
        .setProtectedHeader({ alg: "HS256" });
      if (expiry !== null) jwt.setExpirationTime(expiry);
      return jwt.sign(new TextEncoder().encode(secret));
    }
    const buyer = await session("10", "buyer", "company");
    const alpha = await session("20", "alpha");
    const beta = await session("30", "beta", "tester");

    // Independent POSTs are distinct intents. Pass the same UUID for a retry.
    async function request(token, body, expected, url = path, requestId = randomUUID()) {
      const response = await fetch(base + url, {
        method: !body ? "GET" : [path, "/api/supply-chain/buyer/orders"].includes(url) ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          ...(url === "/api/supply-chain/orders" && requestId && { "Idempotency-Key": requestId }),
          ...(token && { Cookie: "bugbounty_session=" + token }),
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, expected, url + " returned " + response.status);
      const result = await response.json();
      assert.equal(result.success, expected < 300);
      return result;
    }
    await run({ db, base, path, session, request, buyer, alpha, beta, wallet });
  } catch (error) {
    console.error(error.message.replaceAll(password, "[redacted]"));
    process.exitCode = 1;
  } finally {
    server?.close();
    await db?.end();
    try {
      await app?.close();
      // Give Next's separate route context time to release its connections.
      await globalThis.postgresPool?.end();
      await delay(11000);
    } finally {
      docker("stop", container);
    }
  }
  process.exit(process.exitCode ?? 0);
}
