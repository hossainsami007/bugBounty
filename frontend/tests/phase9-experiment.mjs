// Phase 9 functional and paired synthetic experiments. The test harness owns
// a fresh disposable PostgreSQL container and destroys it after the run.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { performanceScore } from "../src/lib/order-performance.ts";
import { eligiblePerformance, lockSupplierForReputation } from "../src/lib/supplier-reputation.ts";
import { withOrderServer } from "./order-server.mjs";
import { generateInputs, seeds, scenarios, sizes, suppliers, rounds, trialMetrics, pairedMetrics, summarize } from "./phase9-metrics.mjs";

const output = resolve(process.argv[2] ?? "../experiments/phase9");
mkdirSync(output, { recursive: true });
if (existsSync(join(output, "experiment-manifest.json"))) throw new Error("Choose a fresh output directory for each run");
const save = (name, value) => writeFileSync(join(output, name), value, "utf8");
const json = value => JSON.stringify(value, null, 2) + "\n";
function csv(rows) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  const field = value => value == null ? "" : '"' + String(value).replaceAll('"', '""') + '"';
  return keys.join(",") + "\n" + rows.map(row => keys.map(key => field(row[key])).join(",")).join("\n") + "\n";
}
const sha = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const inputs = generateInputs();
const manifest = {
  version: 1, status: "running", startedAt: new Date().toISOString(),
  baseline: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  seeds, scenarios, sizes, suppliers, rounds, alpha: 0.5, initialReputation: 50,
  random: "Mulberry32; common uniform draws by seed, round, supplier and indicator; disruption position from next draw",
  plannedTrials: seeds.length * scenarios.length * sizes.length,
  plannedOrders: seeds.length * scenarios.length * sizes.length * suppliers.length * rounds,
  inputRows: inputs.length, inputHash: sha(inputs), trialResults: [],
  definitions: {
    observation: "One round contains one verified order per supplier in stable supplier-ID order; rank measured after all three complete, including initial round 0.",
    stableReputationSD: "Sample SD over rounds 1-60 in A, 1 through disruption round minus one in B, and 1-20 in C.",
    meanAbsoluteChange: "Mean absolute change across 60 own-order updates, including zero-change steps and the initial 50.",
    expectedScore: "Known synthetic probability times 100; forced failure has expected score 0 in its affected order.",
    topAgreement: "Fraction of 60 rounds with top supplier A, except C rounds 21-40 where supplier B is the expected top; B's isolated shock does not change the underlying best supplier.",
    detection: "Supplier 2 top-ranked for three consecutive rounds within 21-40; inclusive delay from round 21 to confirmation; censored if absent.",
    recovery: "After a confirmed detection, supplier 1 top-ranked for three consecutive rounds within 41-60; inclusive delay from round 41; censored if absent, not applicable if detection absent.",
    rankChanges: "Number of rank transitions, including from the initial deterministic ID tie-break.",
    aggregation: "Trial-level mean and sample SD across seeds; censored and not-applicable delays excluded from observed-delay means, counts retained; paired k differences include only jointly observed values.",
  },
};
save("experiment-manifest.json", json(manifest));
save("synthetic-procurement-inputs.csv", csv(inputs));

// Reuse the exact ranking SQL from the existing API without modifying production.
// Fail loudly if its source structure changes; representative authenticated API
// comparisons below verify that the extracted statement produces identical rows.
const buyerSource = readFileSync("src/lib/buyer-session.ts", "utf8");
const rankSource = readFileSync("src/app/api/supply-chain/buyer/suppliers/route.ts", "utf8");
const buyerQuery = buyerSource.match(/export const buyerQuery = `([\s\S]*?)`;/)?.[1];
const rankingQuery = rankSource.match(/database\.query\(\s*`([\s\S]*?)`,\s*\[session\.participantId/)?.[1];
assert(buyerQuery && rankingQuery?.includes("${buyerQuery}") && rankingQuery.includes("ORDER BY current_reputation DESC, eligible.id ASC"));
const rankSql = rankingQuery.replace("${buyerQuery}", buyerQuery);
assert(!rankSql.includes("${"));
const ranking = async client => (await client.query(rankSql, ["10", "buyer", "Parts", 1])).rows;

const allTrajectories = [];
const allMetrics = [];
const completed = new Map();
const group = (scenario, seed, k) => JSON.stringify([scenario, seed, k]);
const keyInputs = rows => rows.map(r => [r.round, r.supplier, r.timely, r.quality, r.quantity]);

async function representative({ db, request, buyer, alpha, beta, session }) {
  const gamma = await session("40", "gamma", "tester");
  for (const [token, name] of [[alpha, "Alpha"], [beta, "Beta"], [gamma, "Gamma"]]) {
    await request(token, { supplierName: name, productCategory: "Parts", availableCapacity: 100 }, 201, "/api/supply-chain/suppliers");
  }
  const apiRanking = async () => (await request(buyer, undefined, 200, "/api/supply-chain/buyer/suppliers?category=Parts&quantity=1")).suppliers;
  assert.deepEqual(await apiRanking(), await ranking(db));
  for (let i = 0; i < 3; i++) {
    const { order } = await request(buyer, { supplierId: 2, quantity: 1, productName: "Representative",
      expectedDeliveryDate: "2099-01-01" }, 201, "/api/supply-chain/orders");
    for (const action of ["accept", "deliver"]) await request(beta, { orderId: order.id, action }, 200);
    await request(buyer, { action: "verify", orderId: order.id, deliveryOnTime: true, qualityAccepted: true,
      quantityAccepted: true }, 200, "/api/supply-chain/buyer/orders");
  }
  const ranks = await apiRanking();
  assert.deepEqual(ranks, await ranking(db));
  assert.equal(ranks[0].current_reputation, "75.00");
  assert.equal(ranks[0].id, "2");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM procurement_audit_outbox WHERE status='pending'")).rows[0].n, 1);
  manifest.representative = { status: "passed", verifiedOrders: 3, rankingMatchesExactSQL: true,
    finalRank: ranks.map(row => ({ supplier: row.id, reputation: row.current_reputation })) };
  console.log("PASS representative authenticated supplier registration, order workflow, ranking query and outbox");
}

async function resetTrial(client) {
  // The client is provided exclusively by the disposable test harness.
  await client.query(`TRUNCATE procurement_audit_submission_history, procurement_audit_outbox,
    order_performance, purchase_orders, reputation_batches, supplier_profiles RESTART IDENTITY`);
  await client.query(`INSERT INTO supplier_profiles (participant_id,supplier_name,product_category,available_capacity)
    VALUES (20,'Alpha','Parts',100),(30,'Beta','Parts',100),(40,'Gamma','Parts',100)`);
}

async function verifyOrder(client, record, k) {
  const score = performanceScore(record.timely, record.quality, record.quantity);
  await client.query("BEGIN");
  try {
    const { rows: [order] } = await client.query(`INSERT INTO purchase_orders
      (buyer_id,supplier_id,product_name,quantity,expected_delivery_date,status)
      VALUES (10,$1,'Synthetic',1,'2099-01-01','delivered') RETURNING id`, [record.supplier]);
    // Match verified-order processing: supplier lock before performance, then
    // completion and the production processor in the same transaction.
    const process = await lockSupplierForReputation(client, String(record.supplier), { k, alpha: 0.5 });
    const verifiedAt = new Date(Date.UTC(2025, 0, 1, 0, 0, (record.round - 1) * 3 + record.supplier)).toISOString();
    const { rows: [performance] } = await client.query(`INSERT INTO order_performance
      (order_id,verification_status,delivery_on_time,quality_accepted,quantity_accepted,performance_score,verified_at)
      VALUES ($1,'verified',$2,$3,$4,$5,$6) RETURNING performance_score`,
      [order.id, record.timely, record.quality, record.quantity, score, verifiedAt]);
    assert.equal(Number(performance.performance_score), score);
    await client.query("UPDATE purchase_orders SET status='completed' WHERE id=$1 AND status='delivered'", [order.id]);
    await process();
    await client.query("COMMIT");
    return score;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function trial(client, scenario, seed, k, outcomes) {
  await resetTrial(client);
  const inputHash = sha(keyInputs(outcomes));
  process.env.PROCUREMENT_DATASET_NAMESPACE = `phase9-${scenario.toLowerCase()}-${seed}-k${k}`;
  const trajectory = [];
  async function observe(round, roundInputs, scores) {
    const ranks = await ranking(client);
    const counts = (await client.query(`SELECT s.id,
        (SELECT count(*)::int ${eligiblePerformance}) AS unbatched
      FROM supplier_profiles s ORDER BY s.id`)).rows;
    assert.equal(ranks.length, 3);
    for (const [position, row] of ranks.entries()) {
      const supplier = Number(row.id);
      const r = Number(row.current_reputation);
      const unbatched = counts.find(c => Number(c.id) === supplier).unbatched;
      assert(r >= 0 && r <= 100);
      assert.equal(row.completed_batches, Math.floor(round / k));
      assert.equal(unbatched, round % k);
      if (!round) assert.equal(r, 50);
      const input = roundInputs.find(r => r.supplier === supplier);
      trajectory.push({ scenario, seed, k, round, supplier, reputation: r, rank: position + 1,
        completedUpdates: row.completed_batches, eligibleUnbatched: unbatched,
        performanceScore: scores[supplier] ?? null, expectedScore: input?.expectedScore ?? null,
        timely: input?.timely ?? null, quality: input?.quality ?? null, quantity: input?.quantity ?? null });
    }
  }
  await observe(0, [], {});
  for (let round = 1; round <= rounds; round++) {
    const records = outcomes.slice((round - 1) * 3, round * 3);
    const scores = {};
    for (const record of records) scores[record.supplier] = await verifyOrder(client, record, k);
    await observe(round, records, scores);
  }
  const actual = (await client.query(`SELECT o.supplier_id, p.delivery_on_time,p.quality_accepted,p.quantity_accepted,
    p.performance_score,p.verification_status,o.status
    FROM purchase_orders o JOIN order_performance p ON p.order_id=o.id ORDER BY o.id`)).rows;
  assert.equal(actual.length, 180);
  const persistedInputs = actual.map((r, i) => {
    assert.equal(r.status, "completed");
    assert.equal(r.verification_status, "verified");
    assert.equal(Number(r.performance_score), performanceScore(r.delivery_on_time, r.quality_accepted, r.quantity_accepted));
    return [Math.floor(i / 3) + 1, Number(r.supplier_id), r.delivery_on_time, r.quality_accepted, r.quantity_accepted];
  });
  assert.equal(sha(persistedInputs), inputHash);
  const batches = (await client.query(`SELECT b.id,b.supplier_id,b.order_count,count(p.id)::int AS members,
      count(DISTINCT p.order_id)::int AS unique_orders,
      count(*) FILTER (WHERE o.supplier_id<>b.supplier_id)::int AS cross_supplier
    FROM reputation_batches b LEFT JOIN order_performance p ON p.reputation_batch_id=b.id
    LEFT JOIN purchase_orders o ON o.id=p.order_id GROUP BY b.id`)).rows;
  assert.equal(batches.length, 180 / k);
  assert(batches.every(b => b.order_count === k && b.members === k && b.unique_orders === k && b.cross_supplier === 0));
  const outbox = (await client.query(`SELECT b.supplier_id,a.status,a.reputation_batch_id,a.canonical_payload
    FROM procurement_audit_outbox a JOIN reputation_batches b ON b.id=a.reputation_batch_id`)).rows;
  assert.equal(outbox.length, batches.length);
  assert.equal(new Set(outbox.map(a => a.reputation_batch_id)).size, batches.length);
  assert(outbox.every(a => a.status === "pending" && JSON.parse(a.canonical_payload).parameters.k === k &&
    JSON.parse(a.canonical_payload).parameters.alpha === "0.5"));
  const final = Object.fromEntries(suppliers.map(s => [s, {
    updates: batches.filter(b => Number(b.supplier_id) === s).length,
    unbatched: trajectory.find(r => r.round === 60 && r.supplier === s).eligibleUnbatched,
    audits: outbox.filter(a => Number(a.supplier_id) === s).length,
  }]));
  return { scenario, seed, k, inputHash, trajectory, final, disruptionRound: outcomes[0].disruptionRound };
}

function report(summary) {
  const fmt = v => v == null ? "—" : Number(v).toFixed(3);
  const find = (scenario, k, supplier, metric) => summary.find(r =>
    r.scenario === scenario && r.k === k && r.comparisonK == null && r.supplier === supplier && r.metric === metric);
  const cell = (scenario, k, supplier, metric) => {
    const r = find(scenario, k, supplier, metric);
    return r ? `${fmt(r.mean)} ± ${fmt(r.sd)} (n=${r.observed})` : "—";
  };
  const table = [
    "| Scenario | k | Alpha stable SD | Alpha mean abs. change/order | Alpha MAE | Top agreement | Alpha shock deviation | Detection | Recovery |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...scenarios.flatMap(s => sizes.map(k => `| ${s} | ${k} | ${cell(s,k,1,"stable_reputation_sd")} | ${cell(s,k,1,"mean_absolute_change")} | ${cell(s,k,1,"mae_expected_score")} | ${cell(s,k,"ALL","top_agreement_fraction")} | ${cell(s,k,1,"isolated_failure_max_deviation")} | ${cell(s,k,"ALL","detection_delay_rounds")} | ${cell(s,k,"ALL","recovery_delay_rounds")} |`)),
  ].join("\n");
  const delays = summary.filter(r => r.scenario === "C" && r.comparisonK == null && r.metric.endsWith("delay_rounds"));
  return `# Phase 9 — Controlled synthetic experimental evaluation

Status: ${manifest.status}. Baseline ${manifest.baseline}. Completed ${manifest.trialResults.length} of ${manifest.plannedTrials} trial configurations, ${manifest.processedOrders} bulk orders, plus ${manifest.representative?.verifiedOrders ?? 0} representative API orders.

## Method

Actual production performanceScore and lockSupplierForReputation execute against disposable PostgreSQL. Each verified order is completed within an individual transaction that holds the production supplier lock. The production eligibility expression is used for unbatched counts, and the exact buyer ranking SQL is extracted from its existing source and compared with the authenticated API in the representative check. No blockchain is running or contacted. Identical pre-generated uniforms and outcomes are paired across k within each seed/scenario; B and C reuse A's uniforms. Three equally eligible suppliers, 60 orders each, 10 independent seeds, scenarios A/B/C, k=1/3/5, alpha=0.5, initial reputation 50. Three indicators are scored by the existing scoring service and stored to the existing PostgreSQL precision.

## Metrics

${Object.entries(manifest.definitions).map(([k,v])=>`- **${k}** — ${v}`).join("\n")}

## Results (trial means ± sample standard deviations)

${table}

Top agreement is a fraction; delays are inclusive observation rounds. For the censored delay metrics, means use only observed trials. See the complete CSV for all supplier-level metrics and paired differences.

| k | Delay metric | Observed | Censored | Not applicable |
|---:|---|---:|---:|---:|
${delays.map(r=>`| ${r.k} | ${r.metric} | ${r.observed} | ${r.censored} | ${r.notApplicable} |`).join("\n")}

Pending audit commitments generated across all completed runs: ${allMetrics.filter(r=>r.metric==="pending_audits"&&r.supplier==="ALL").reduce((sum,r)=>sum+r.value,0)}. They are PostgreSQL outbox entries; no experimental transaction was sent.

## Interpretation

Fixed alpha=0.5 applies per reputation update: k=1 updates every order, k=3 every third, k=5 every fifth. Consequently, historical influence per order differs, and slower responsiveness and smoothing can both arise from fewer updates. These controlled synthetic comparisons do not establish real-world supplier-selection effectiveness or consensus performance. Phase 8F is separate functional blockchain validation.

## Reproduction

From frontend with Docker Desktop running and the Besu nodes stopped, run:

\`\`\`powershell
node tests/phase9-experiment.mjs ../experiments/phase9-reproduction
\`\`\`

Choose a fresh output directory; the runner refuses to overwrite a prior manifest. Each run creates and removes a disposable PostgreSQL container. The seed and input hashes are in experiment-manifest.json. Record timestamps used for synthetic verification are deterministic. The production batch evaluation timestamps are actual database clock values. Files: experiment-manifest.json, synthetic-procurement-inputs.csv, reputation-trajectories.csv, trial-metrics.csv (including per-seed paired differences), experiment-summary.csv, and this report. Runner and metrics module are in frontend/tests. No production scoring, ranking, consensus or reputation logic changed.
`;
}

await withOrderServer(async context => {
  const { db } = context;
  manifest.databaseVersion = (await db.query("SHOW server_version")).rows[0].server_version;
  await db.query(readFileSync("../database/migrations/010_procurement_audit_submission.sql", "utf8"));
  await representative(context);
  const client = await db.connect();
  try {
    for (const seed of seeds) {
      for (const scenario of scenarios) {
        const outcomes = inputs.filter(r => r.scenario === scenario && r.seed === seed);
        for (const k of sizes) {
          const result = await trial(client, scenario, seed, k, outcomes);
          if (k !== 1) assert.equal(result.inputHash, completed.get(group(scenario, seed, 1)).inputHash);
          completed.set(group(scenario, seed, k), result);
          allTrajectories.push(...result.trajectory);
          allMetrics.push(...trialMetrics(result, completed.get(group("A", seed, k))));
          manifest.trialResults.push({ scenario, seed, k, inputHash: result.inputHash, orders: 180, status: "passed" });
        }
      }
      console.log(`PASS seed ${seed}: nine matched configurations, ${manifest.trialResults.length} trials complete`);
    }
    manifest.status = "passed";
  } catch (error) {
    manifest.status = "incomplete";
    manifest.failure = "Trial execution or invariant failed; see console assertion";
    throw error;
  } finally {
    client.release();
    manifest.processedOrders = manifest.trialResults.reduce((sum, row) => sum + row.orders, 0);
    manifest.completedAt = new Date().toISOString();
    const metrics = [...allMetrics, ...pairedMetrics(allMetrics)];
    const summary = summarize(metrics);
    save("experiment-manifest.json", json(manifest));
    save("reputation-trajectories.csv", csv(allTrajectories));
    save("trial-metrics.csv", csv(metrics));
    save("experiment-summary.csv", csv(summary));
    save("phase9-experimental-report.md", report(summary));
  }
});
