export const seeds = Array.from({ length: 10 }, (_, i) => i + 1);
export const scenarios = ["A", "B", "C"];
export const sizes = [1, 3, 5];
export const suppliers = [1, 2, 3];
export const rounds = 60;

// Mulberry32, with one shared draw per seed/round/supplier/indicator.
function generator(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateInputs() {
  const all = [];
  for (const seed of seeds) {
    const random = generator(seed);
    const draws = Array.from({ length: rounds }, (_, round) => suppliers.map(supplier => ({
      round: round + 1, supplier, uniforms: [random(), random(), random()],
    }))).flat();
    const disruptionRound = 21 + Math.floor(random() * 5);
    for (const scenario of scenarios) {
      for (const { round, supplier, uniforms } of draws) {
        const base = [0.90, 0.75, 0.55][supplier - 1];
        const probability = scenario === "C" && supplier === 1 && round >= 21 && round <= 40 ? 0.30 : base;
        const forcedFailure = scenario === "B" && supplier === 1 && round === disruptionRound;
        const [timely, quality, quantity] = uniforms.map(u => !forcedFailure && u < probability);
        all.push({ scenario, seed, round, supplier, probability, expectedScore: forcedFailure ? 0 : probability * 100,
          forcedFailure, disruptionRound, uTimely: uniforms[0], uQuality: uniforms[1], uQuantity: uniforms[2],
          timely, quality, quantity });
      }
    }
  }
  return all;
}

export function mean(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}
export function sd(values) {
  if (values.length < 2) return null;
  const center = mean(values);
  return Math.sqrt(values.reduce((sum, v) => sum + (v - center) ** 2, 0) / (values.length - 1));
}

// A sustained ranking change is confirmed on the third consecutive round.
function confirmation(observations, expectedTop, from, to) {
  let streak = 0;
  for (let round = from; round <= to; round++) {
    streak = observations[round - 1] === expectedTop ? streak + 1 : 0;
    if (streak === 3) return round;
  }
  return null;
}

export function trialMetrics(trial, baseline) {
  const { scenario, seed, k, inputHash, trajectory, final } = trial;
  const rows = [];
  const add = (supplier, metric, value, status = "observed") =>
    rows.push({ scenario, seed, k, supplier, metric, value, status, inputHash, comparisonK: null });
  const top = trajectory.filter(r => r.round > 0 && r.rank === 1).map(r => r.supplier);
  const stableEnd = scenario === "A" ? 60 : scenario === "B" ? trial.disruptionRound - 1 : 20;
  for (const supplier of suppliers) {
    const series = trajectory.filter(r => r.supplier === supplier);
    const actual = series.slice(1);
    add(supplier, "final_reputation", series.at(-1).reputation);
    add(supplier, "completed_updates", final[supplier].updates);
    add(supplier, "eligible_unbatched", final[supplier].unbatched);
    add(supplier, "pending_audits", final[supplier].audits);
    add(supplier, "mean_absolute_change", mean(actual.map((r, i) => Math.abs(r.reputation - series[i].reputation))));
    add(supplier, "stable_reputation_sd", sd(actual.slice(0, stableEnd).map(r => r.reputation)));
    add(supplier, "mae_expected_score", mean(actual.map(r => Math.abs(r.reputation - r.expectedScore))));
    add(supplier, "rank_changes", actual.filter((r, i) => r.rank !== series[i].rank).length);
    if (scenario === "B" && supplier === 1) {
      const unaffected = baseline.trajectory.filter(r => r.supplier === 1);
      add(supplier, "isolated_failure_max_deviation", Math.max(...series.map((r, i) => Math.abs(r.reputation - unaffected[i].reputation))));
    }
  }
  add("ALL", "completed_updates", suppliers.reduce((sum, s) => sum + final[s].updates, 0));
  add("ALL", "eligible_unbatched", suppliers.reduce((sum, s) => sum + final[s].unbatched, 0));
  add("ALL", "pending_audits", suppliers.reduce((sum, s) => sum + final[s].audits, 0));
  add("ALL", "top_agreement_fraction", mean(top.map((s, i) => Number(s === (scenario === "C" && i >= 20 && i < 40 ? 2 : 1)))));
  const initialTop = trajectory.find(r => r.round === 0 && r.rank === 1).supplier;
  add("ALL", "top_rank_changes", top.filter((s, i) => s !== (i ? top[i - 1] : initialTop)).length);
  if (scenario === "C") {
    const detection = confirmation(top, 2, 21, 40);
    const recovery = detection === null ? null : confirmation(top, 1, 41, 60);
    add("ALL", "detection_delay_rounds", detection === null ? null : detection - 20, detection === null ? "censored" : "observed");
    add("ALL", "recovery_delay_rounds", recovery === null ? null : recovery - 40,
      detection === null ? "not_applicable" : recovery === null ? "censored" : "observed");
  }
  return rows;
}

export function pairedMetrics(metrics) {
  const index = new Map(metrics.map(r => [JSON.stringify([r.scenario, r.seed, r.k, r.supplier, r.metric]), r]));
  return metrics.filter(r => r.k !== 1).flatMap(r => {
    const comparisons = r.k === 3 ? [1] : [1, 3];
    return comparisons.map(k => {
      const other = index.get(JSON.stringify([r.scenario, r.seed, k, r.supplier, r.metric]));
      const observed = r.status === "observed" && other?.status === "observed";
      return { ...r, value: observed ? r.value - other.value : null, status: observed ? "observed" : "unpaired",
        comparisonK: k };
    });
  });
}

export function summarize(metrics) {
  const groups = new Map();
  for (const row of metrics) {
    const key = JSON.stringify([row.scenario, row.k, row.comparisonK, row.supplier, row.metric]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => {
    const { scenario, k, comparisonK, supplier, metric } = group[0];
    const values = group.filter(r => r.status === "observed").map(r => r.value);
    return { scenario, k, comparisonK, supplier, metric, trials: group.length, observed: values.length,
      censored: group.filter(r => r.status === "censored").length,
      notApplicable: group.filter(r => r.status === "not_applicable").length,
      unpaired: group.filter(r => r.status === "unpaired").length,
      mean: values.length ? mean(values) : null, sd: sd(values) };
  });
}
