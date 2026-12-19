# Phase 9 — Controlled synthetic experimental evaluation

Status: passed. Baseline e91338251cd22010e63846f196a23f6a748620c3. Completed 90 of 90 trial configurations, 16200 bulk orders, plus 3 representative API orders.

## Method

Actual production performanceScore and lockSupplierForReputation execute against disposable PostgreSQL. Each verified order is completed within an individual transaction that holds the production supplier lock. The production eligibility expression is used for unbatched counts, and the exact buyer ranking SQL is extracted from its existing source and compared with the authenticated API in the representative check. No blockchain is running or contacted. Identical pre-generated uniforms and outcomes are paired across k within each seed/scenario; B and C reuse A's uniforms. Three equally eligible suppliers, 60 orders each, 10 independent seeds, scenarios A/B/C, k=1/3/5, alpha=0.5, initial reputation 50. Three indicators are scored by the existing scoring service and stored to the existing PostgreSQL precision.

## Metrics

- **observation** — One round contains one verified order per supplier in stable supplier-ID order; rank measured after all three complete, including initial round 0.
- **stableReputationSD** — Sample SD over rounds 1-60 in A, 1 through disruption round minus one in B, and 1-20 in C.
- **meanAbsoluteChange** — Mean absolute change across 60 own-order updates, including zero-change steps and the initial 50.
- **expectedScore** — Known synthetic probability times 100; forced failure has expected score 0 in its affected order.
- **topAgreement** — Fraction of 60 rounds with top supplier A, except C rounds 21-40 where supplier B is the expected top; B's isolated shock does not change the underlying best supplier.
- **detection** — Supplier 2 top-ranked for three consecutive rounds within 21-40; inclusive delay from round 21 to confirmation; censored if absent.
- **recovery** — After a confirmed detection, supplier 1 top-ranked for three consecutive rounds within 41-60; inclusive delay from round 41; censored if absent, not applicable if detection absent.
- **rankChanges** — Number of rank transitions, including from the initial deterministic ID tie-break.
- **aggregation** — Trial-level mean and sample SD across seeds; censored and not-applicable delays excluded from observed-delay means, counts retained; paired k differences include only jointly observed values.

## Results (trial means ± sample standard deviations)

| Scenario | k | Alpha stable SD | Alpha mean abs. change/order | Alpha MAE | Top agreement | Alpha shock deviation | Detection | Recovery |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 1 | 10.748 ± 2.661 (n=10) | 7.675 ± 1.626 (n=10) | 9.085 ± 1.634 (n=10) | 0.787 ± 0.125 (n=10) | — | — | — |
| A | 3 | 10.577 ± 1.414 (n=10) | 2.001 ± 0.346 (n=10) | 7.781 ± 1.976 (n=10) | 0.877 ± 0.134 (n=10) | — | — | — |
| A | 5 | 12.011 ± 0.795 (n=10) | 1.110 ± 0.113 (n=10) | 9.002 ± 2.011 (n=10) | 0.915 ± 0.158 (n=10) | — | — | — |
| B | 1 | 11.549 ± 3.333 (n=10) | 8.774 ± 1.524 (n=10) | 9.932 ± 1.693 (n=10) | 0.757 ± 0.132 (n=10) | 48.333 ± 5.272 (n=10) | — | — |
| B | 3 | 12.895 ± 2.508 (n=10) | 2.161 ± 0.221 (n=10) | 9.833 ± 2.303 (n=10) | 0.847 ± 0.161 (n=10) | 16.114 ± 1.758 (n=10) | — | — |
| B | 5 | 13.336 ± 1.964 (n=10) | 1.247 ± 0.159 (n=10) | 11.028 ± 2.211 (n=10) | 0.865 ± 0.170 (n=10) | 9.667 ± 1.053 (n=10) | — | — |
| C | 1 | 11.762 ± 3.454 (n=10) | 10.447 ± 1.019 (n=10) | 10.877 ± 1.897 (n=10) | 0.760 ± 0.102 (n=10) | — | 3.200 ± 0.422 (n=10) | 6.600 ± 2.547 (n=10) |
| C | 3 | 12.928 ± 2.540 (n=10) | 3.403 ± 0.430 (n=10) | 15.271 ± 1.880 (n=10) | 0.772 ± 0.074 (n=10) | — | 4.500 ± 1.581 (n=10) | 10.600 ± 2.366 (n=10) |
| C | 5 | 12.942 ± 2.379 (n=10) | 2.516 ± 0.201 (n=10) | 22.157 ± 1.835 (n=10) | 0.687 ± 0.106 (n=10) | — | 6.600 ± 1.265 (n=10) | 13.250 ± 3.536 (n=8) |

Top agreement is a fraction; delays are inclusive observation rounds. For the censored delay metrics, means use only observed trials. See the complete CSV for all supplier-level metrics and paired differences.

| k | Delay metric | Observed | Censored | Not applicable |
|---:|---|---:|---:|---:|
| 1 | detection_delay_rounds | 10 | 0 | 0 |
| 1 | recovery_delay_rounds | 10 | 0 | 0 |
| 3 | detection_delay_rounds | 10 | 0 | 0 |
| 3 | recovery_delay_rounds | 10 | 0 | 0 |
| 5 | detection_delay_rounds | 10 | 0 | 0 |
| 5 | recovery_delay_rounds | 8 | 2 | 0 |

Pending audit commitments generated across all completed runs: 8280. They are PostgreSQL outbox entries; no experimental transaction was sent.

## Interpretation

Fixed alpha=0.5 applies per reputation update: k=1 updates every order, k=3 every third, k=5 every fifth. Consequently, historical influence per order differs, and slower responsiveness and smoothing can both arise from fewer updates. These controlled synthetic comparisons do not establish real-world supplier-selection effectiveness or consensus performance. Phase 8F is separate functional blockchain validation.

## Reproduction

From frontend with Docker Desktop running and the Besu nodes stopped, run:

```powershell
node tests/phase9-experiment.mjs ../experiments/phase9-reproduction
```

Choose a fresh output directory; the runner refuses to overwrite a prior manifest. Each run creates and removes a disposable PostgreSQL container. The seed and input hashes are in experiment-manifest.json. Record timestamps used for synthetic verification are deterministic. The production batch evaluation timestamps are actual database clock values. Files: experiment-manifest.json, synthetic-procurement-inputs.csv, reputation-trajectories.csv, trial-metrics.csv (including per-seed paired differences), experiment-summary.csv, and this report. Runner and metrics module are in frontend/tests. No production scoring, ranking, consensus or reputation logic changed.

## Measured trade-offs

In Scenario A, the mean absolute reputation change per order for Alpha fell from 7.675 points at k=1 to 2.001 at k=3 and 1.110 at k=5. Mean top-rank switches per 60-round trial were 11.7, 3.1 and 1.1 respectively. Top-ranked supplier agreement was 78.67%, 87.67% and 91.50%. The stable-period standard deviation for Alpha did not decrease monotonically (10.748, 10.577 and 12.011). That measure includes initial convergence from reputation 50.

In Scenario B, the mean maximum deviation from the paired unaffected Alpha trajectory decreased from 48.333 to 16.114 and 9.667 reputation points. Scenario C showed slower detection and recovery as k increased. Mean observed detection delays were 3.2, 4.5 and 6.6 rounds. Mean observed recovery delays were 6.6, 10.6 and 13.25 rounds respectively. Two k=5 trials (seeds 2 and 10) did not meet the recovery criterion by round 60. The reported 13.25-round mean uses the eight observed recoveries.

| k | Configurations | Verified orders | Pending outbox commitments | Commitments per 180-order trial |
|---:|---:|---:|---:|---:|
| 1 | 30 | 5400 | 5400 | 180 |
| 3 | 30 | 5400 | 1800 | 60 |
| 5 | 30 | 5400 | 1080 | 36 |
| Total | 90 | 16200 | 8280 | |

The workload above excludes the three representative API orders. The 60-order horizon is divisible by all three batch sizes, so final incomplete-batch counts are zero. Intermediate incomplete-batch counts were checked after every round.

The observed trade-off is reduced per-order movement and isolated-failure sensitivity alongside delayed adaptation. Scenario C agreement was 76.00% at k=1, 77.17% at k=3 and 68.67% at k=5. No inferential statistical test was performed. Seeds, exact observations and paired differences are retained for subsequent analysis.

## Validation and regression results

| Check | Actual result |
|---|---|
| Representative authenticated API workflow and ranking equivalence | Passed; three verified orders and one outbox commitment |
| Production-service bulk trials | 90/90 passed; 16,200 verified orders |
| Identical input hashes across k | 30/30 seed-scenario groups passed |
| Generated input reproducibility | 5,400 deterministic input rows; common draws and all ten disruptions verified |
| Export integrity | 16,470 trajectory rows, including 270 initial observations; 5,400 trial-metric and paired-result rows; 540 summary rows |
| Initial reputation 50, range 0–100, exact k membership, no duplicate/cross-supplier batches, remainder counts and pending outbox equality | Passed for all trial configurations |
| Buyer orders regression | Passed |
| Supplier orders regression | Passed |
| Supplier reputation regression | Passed |
| Supplier selection regression | Passed |
| Transactional outbox regression | Passed |
| Canonical commitment unit regression | 6 passed |
| JavaScript syntax and targeted ESLint | Passed |
| Frontend TypeScript | Passed |

There were no incomplete experimental runs or failed regressions. Censored recovery observations are distinct from execution failures.

## Final repository status

Branch thesis/supply-chain-setup, HEAD e91338251cd22010e63846f196a23f6a748620c3. Eight new untracked files: the two runner modules and six result files listed above. No tracked source files were modified, staged, committed or pushed. The eight-node Besu network remained stopped and no experimental commitments were sent to any blockchain.
