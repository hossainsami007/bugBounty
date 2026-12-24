import { database } from "../src/lib/database.ts";
import { AuditChain, auditHealth, loadAuditConfig, reconcileAudit, submitNextAudit } from "../src/lib/procurement-audit-submission.ts";

async function report(result: string) {
  const health = await auditHealth(database);
  console.log(JSON.stringify({ result, ...health }));
  if (health.state === "blocked" || ["blocked", "unresolved", "conflict", "failed"].includes(result)) return 3;
  if (result === "ineligible") return 4;
  if (result === "busy" || result === "retry" || ["processing", "retryable"].includes(health.state)) return 2;
  return health.state === "attention" ? 3 : 0;
}

async function main() {
  const [command = "1", id, ...extra] = process.argv.slice(2);
  if (extra.length || (command === "reconcile" ? !id : id !== undefined)) throw new Error("Invalid arguments");
  if (command === "health") {
    process.exitCode = await report("health");
    return;
  }
  const limit = command === "reconcile" ? 1 : Number(command);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid limit");
  const key = process.env.PROCUREMENT_AUDIT_WRITER_PRIVATE_KEY;
  if (!key) throw new Error("Missing writer configuration");
  const chain = new AuditChain(loadAuditConfig(process.env), key);
  try {
    if (command === "reconcile" && id) {
      process.exitCode = await report(await reconcileAudit(database, chain, id));
      return;
    }
    let outcome = "idle";
    for (let i = 0; i < limit; i++) {
      const status = await submitNextAudit(database, chain);
      console.log("Procurement audit:", status);
      outcome = status;
      if (status !== "anchored") break;
    }
    process.exitCode = await report(outcome);
  } finally {
    chain.provider.destroy();
  }
}

main().finally(() => database.end()).catch(() => {
  console.error("Procurement audit worker stopped. Check configuration and database connectivity.");
  process.exitCode = 1;
});
