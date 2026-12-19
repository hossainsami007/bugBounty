import { database } from "../src/lib/database.ts";
import { AuditChain, loadAuditConfig, submitNextAudit } from "../src/lib/procurement-audit-submission.ts";

async function main() {
  const limit = Number(process.argv[2] ?? "1");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid limit");
  const key = process.env.PROCUREMENT_AUDIT_WRITER_PRIVATE_KEY;
  if (!key) throw new Error("Missing writer configuration");
  const chain = new AuditChain(loadAuditConfig(process.env), key);
  try {
    for (let i = 0; i < limit; i++) {
      const status = await submitNextAudit(database, chain);
      console.log("Procurement audit:", status);
      if (status === "blocked") {
        process.exitCode = 1;
        break;
      }
      if (status === "idle" || status === "busy") break;
    }
  } finally {
    chain.provider.destroy();
  }
}

main().catch(() => {
  console.error("Procurement audit worker stopped. Check configuration and database connectivity.");
  process.exitCode = 1;
}).finally(() => database.end());
