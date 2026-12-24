# Procurement audit worker recovery

Run from `frontend` with migration 010 installed. Use a trusted process
environment for configuration. Keep the writer exclusive to one database.
Stop older worker versions before upgrading, since they cannot recognize a
recovery lease. Never put writer material or database URLs in command arguments.

## Inspect

`npm run --silent audit:submit -- health` reads PostgreSQL only. It needs
`DATABASE_URL` and no writer or RPC. Read the final JSON line. The snapshot
does not establish node availability, finality or authorization.

| State | Meaning |
| --- | --- |
| idle | No outstanding rows or terminal incidents |
| pending | Work awaits normal submission |
| retryable | Retry scheduled or lease expired. Check next_retry and expired |
| processing | A lease is active. Check earliest_lease before intervening |
| blocked | A terminal prepared row or expired recovery prevents new signing |
| attention | Terminal incidents remain without a prepared sequencing barrier |

Counts overlap. A retrying prepared row can hold back new work during backoff.
Check unresolved, prepared_id, prepared_status, prepared_attempts and prepared_reason.
The blocker field identifies the lowest eligible outbox ID. Never substitute a
batch number. If several blockers exist, inspect health after each operation.
Failed and conflict counts include older incidents even after subsequent work succeeds.

## Reconcile one blocker

1. Check the configured local RPC, expected chain and genesis, deployment block,
   contract address and runtime, and current authorized writer against trusted
   deployment records. Restore connectivity or configuration first. Use the
   same environment as normal submission. Keep signed bytes out of logs.
2. For example, if health reports blocker 3, run
   `npm run --silent audit:submit -- reconcile 3`. This takes the worker lock
   and a fenced 120-second lease. It only reads chain evidence for the saved
   transaction. It cannot prepare, replace, broadcast or reset attempts.
   A rotated authorized operator can check the original writer's evidence.
   Ordinary retries follow the same receipt rule. Even when another transaction
   recorded the exact digest, the prepared nonce stays unresolved until the
   original receipt is verified. Only rows without a prepared transaction can
   adopt a verified historical commitment. A matching digest stops rebroadcast.
3. Run health again. A successful receipt with matching transaction, event
   and contract digest anchors the row. A verified revert records a failed
   audit and releases sequencing, requiring separate incident review.
   Missing receipt, mismatched digest, another writer's commitment alone,
   or inconsistent evidence leave the barrier in place. Check the original
   transaction on the trusted local node and retry reconciliation after new
   evidence appears. Escalate persistent uncertainty to the chain operator.
   Never clear the prepared bytes, change the nonce, edit statuses or unlock
   work manually. A permanently dropped transaction may block indefinitely.
4. After a crash, wait for lease expiry and run reconcile again for the same
   ID. Normal polling cannot take over a recovery lease. History records
   processing and outcome transitions under the original submission attempt.
5. Once blockers clear, run `npm run --silent audit:submit -- 1` and check
   health. Normal limits are 1–100, default 1. The worker stops at the first
   non-anchored outcome. Ordinary retries can resend identical persisted bytes.

## Process exit codes

| Code | Meaning |
| --- | --- |
| 0 | Healthy snapshot, successful work or idle. Pending work can remain |
| 1 | Invalid invocation, configuration, database or unexpected worker error |
| 2 | Busy, processing or retryable. Respect the lease or backoff |
| 3 | Blocked, identity check failed, unresolved evidence or terminal incident |
| 4 | Requested ID ineligible when no terminal blocker takes precedence |

Inspect both result and state. An identity failure can produce result
`blocked` while the database still reports pending. A database blocker takes
precedence over an ineligible target. Report only the public summary to operators.
