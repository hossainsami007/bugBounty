import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { auditKey, canonicalBatch, digestUtf8 } from "../src/lib/procurement-audit.ts";

const row = {
  id: "9007199254740993", order_id: "9223372036854775807", delivery_on_time: false,
  quality_accepted: true, quantity_accepted: false, performance_score: "40.0",
  verified_at: "2025-02-28T15:04:05.000001Z",
};
const batch = {
  version: 1, dataset_namespace: "synthetic-test-v1", batch_id: "9007199254740992",
  supplier_id: "9007199254740993", batch_number: 1, order_count: 3,
  batch_score: "40", previous_reputation: "50.00", updated_reputation: "45.0",
  parameters: { k: 3, alpha: "0.500" },
  records: [row, { ...row, id: "9", order_id: "2" },
    { ...row, id: "10", order_id: "3", verified_at: "2025-02-28T15:04:05.000000Z" }],
};
const result = canonicalBatch(batch);

test("reproduce the stored Phase 8D PostgreSQL example byte for byte", () => {
  const payload = '{"version":1,"dataset_namespace":"synthetic-test-v1","batch_id":"8","supplier_id":"3","batch_number":1,"order_count":1,"batch_score":"0.00","previous_reputation":"50.00","updated_reputation":"12.50","parameters":{"k":1,"alpha":"0.25"},"records":[{"id":"6","order_id":"7","delivery_on_time":false,"quality_accepted":false,"quantity_accepted":false,"performance_score":"0.00","verified_at":"2025-01-01T00:00:00.123456Z"}]}';
  assert.deepEqual(canonicalBatch(JSON.parse(payload)), {
    payload,
    key: "0x06b0f156ecde1b61203074a4e6a690d263097dc7a109a83e6f42673073d61913",
    digest: "0xc78c142b86d73cd9fa5aef0d99f4511341dd0f2b2c49a005fc659c8ddde843ba",
  });
});

test("Keccak-256 empty message and abc known answers", () => {
  assert.equal(digestUtf8(""), "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  assert.equal(digestUtf8("abc"), "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
});

test("v1 field order, exact integers, decimals, microseconds and numeric ties", () => {
  const reversed = obj => Object.fromEntries(Object.entries(obj).reverse());
  assert.deepEqual(canonicalBatch(reversed({ ...batch, batch_score: "40.00",
    parameters: { alpha: "0.5", k: 3 }, records: batch.records.map(reversed).reverse() })), result);
  const data = JSON.parse(result.payload);
  assert.deepEqual(data.records.map(r => r.id), ["10", "9", row.id]);
  assert.equal(data.records[2].order_id, row.order_id);
  assert.equal(data.records[2].performance_score, "40.00");
  assert.equal(data.batch_score, "40.00");
  assert.equal(data.parameters.alpha, "0.5");
  assert.equal(digestUtf8(result.payload), result.digest);
  assert.doesNotMatch(result.payload, /\s/);
});

test("stable across process locale and timezone", () => {
  for (const [TZ, LANG] of [["Asia/Dhaka", "bn_BD.UTF-8"], ["America/New_York", "en_US.UTF-8"]]) {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import {canonicalBatch} from './src/lib/procurement-audit.ts';
       process.stdout.write(JSON.stringify(canonicalBatch(${JSON.stringify(batch)})))`],
    { env: { ...process.env, TZ, LANG }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(output), result);
  }
});

test("content changes digest only, namespace and batch change identity", () => {
  const changed = structuredClone(batch);
  changed.records[0].quality_accepted = false;
  assert.notEqual(canonicalBatch(changed).digest, result.digest);
  assert.equal(canonicalBatch(changed).key, result.key);
  assert.equal(auditKey(batch.dataset_namespace, batch.batch_id), result.key);
  assert.notEqual(auditKey(batch.dataset_namespace, "9007199254740993"), result.key);
  assert.notEqual(auditKey("other", batch.batch_id), result.key);
  assert.notEqual(auditKey("a1", "23"), auditKey("a12", "3"));
});

test("reject malformed, ambiguous, incomplete and duplicate data", () => {
  for (const patch of [
    { version: 2 }, { dataset_namespace: "" }, { batch_id: 1 }, { supplier_id: "01" },
    { batch_id: "9223372036854775808" }, { batch_score: "100.01" }, { batch_score: "0.005" },
    { updated_reputation: undefined }, { parameters: { k: 3, alpha: "0.0" } },
    { order_count: 2 }, { records: [] }, { records: [row,row,row] }, { extra: true },
  ]) assert.throws(() => canonicalBatch({ ...batch, ...patch }));
  for (const patch of [{ verified_at: "2025-02-29T00:00:00.000000Z" },
    { verified_at: "2025-01-01T00:00:00Z" }, { delivery_on_time: 1 }, { performance_score: null },
    { order_id: "2" }, { id: "9" }]) {
    assert.throws(() => canonicalBatch({ ...batch, records: [{ ...row, ...patch }, ...batch.records.slice(1)] }));
  }
});
