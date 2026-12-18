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

export async function withOrderServer(run, beforeAuditMigration) {
  const container = docker("run", "--rm", "-d", "--tmpfs", "/var/lib/postgresql/data",
    "-p", "127.0.0.1::5432", "-e", "POSTGRES_PASSWORD", "postgres:17");
  let app, server, db;
  try {
    const port = docker("port", container, "5432/tcp").split(":").pop();
    process.env.DATABASE_URL = `postgres://postgres:${password}@127.0.0.1:${port}/postgres`;
    process.env.AUTH_SESSION_SECRET = secret;
    process.env.PROCUREMENT_DATASET_NAMESPACE = "synthetic-test-v1";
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
    await beforeAuditMigration?.(db);
    await db.query(readFileSync("../database/migrations/009_procurement_audit_outbox.sql", "utf8"));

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
        method: !body ? "GET" : [path, "/api/supply-chain/buyer/orders"].includes(url) ? "PATCH" : "POST",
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
    await run({ db, base, path, session, request, buyer, alpha, beta });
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
