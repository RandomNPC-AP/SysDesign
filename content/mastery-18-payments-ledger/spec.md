# Spec: M18 · Design a Payment System & Ledger

- **Slug / chapter id:** `mastery-18-payments-ledger` → `src/chapters/mastery/18-payments-ledger/` (`index.tsx`, `sim.ts`, `data.tsx`, `Simulator.tsx`).
- **Type:** Case Study → pressures `mastery-17-distributed-transactions` (applies its outbox, saga, pivot and idempotent-compensation mechanics to a PSP, webhooks and a double-entry ledger without re-teaching them).
- **Synthesized sources:** Alex Xu *System Design Interview* Vol 2 **Ch 11** Payment System (pay-in/pay-out flow, payment service → payment executor → PSP, ledger, wallet, reconciliation, retry/idempotency, exactly-once, consistency with the PSP) and **Ch 12** Digital Wallet (balance transfer between shards, distributed transactions with 2PC / TC/C / saga, event sourcing for reproducibility) · Ford, Richards, Sadalage, Dehghani *Software Architecture: The Hard Parts* **Ch 12** Transactional Sagas (compensations, state management) · DDIA 2nd Ed **Ch 12** Stream Processing (event sourcing, "the end-to-end argument" / end-to-end idempotence via request ids). Check section names against your copies.
- **3-Lens angle:**
  - **FAANG:** Idempotency keys at every hop and an append-only double-entry ledger; reconciliation is the source of truth, not the happy path. Stripe's Ledger processes ~5 billion events/day and flags problems as **clearing accounts that should be zero but aren't** *(verified, Stripe 2024)*.
  - **Data/Infra:** The ledger is an event log; reconciliation against PSP reports and settlement files is a batch correctness job with alerts. Uber's LedgerStore holds hundreds of billions of ledgers with 2+ trillion indexes and uses order-independent checksums per time window to prove backfills complete *(verified, Uber 2024)*.
  - **SaaS:** You integrate Stripe or Adyen. Your real risks are a timeout with unknown outcome, webhook duplicates and out-of-order delivery (Stripe does not guarantee order and retries for up to 3 days *(verified, Stripe docs)*), and charging before your own DB has a record.
- **Overlap boundary (enforced):**
  - Outbox, saga orchestration, pivot ordering (reserve → charge → ship), semantic locks, 2PC blocking and idempotent compensations are `mastery-17`. They are **applied** here (the payment intent row is an outbox-style write-ahead record; refunds are compensations) and not re-derived. M17's flaws (commit-then-publish, XA TM log, charge-before-reserve, CONFIRMED before the saga completes) are not reused.
  - "Retry without an idempotency key" is `mastery-10`'s RFC flaw; Stripe 2017 idempotency and Brandur's idempotency keys are M06/M10 readings. This chapter teaches what those don't: **key scope** (per payment vs per HTTP attempt), **the unknown outcome as a state**, PSP key-retention windows (24 h vs 7–14 days), and **crash between the PSP call and the DB write**.
  - The payments-ledger failover drill (replication RPO) is `ddia-05`. Lost updates on a balance row (`mastery-09`) are referenced only; the ledger flaw here is the missing double-entry invariant, not a race.
  - Kafka EOS / CDC internals are `mastery-19`; hot-row ceilings are M09 (reused for the hot merchant account, not re-derived); retry storms (`ddia-06`) and overload (`mastery-23`) are not flaws or presets here.
  - Readings must not be GitHub 2018, Cloudflare 2020, Dynamo, Discord trillions, AWS retries, or anything in the Continuity Ledger (Stripe idempotency 2017, Brandur, Debezium outbox, SeatGeek outbox, Cadence and Garcia-Molina Sagas are taken).
- **Primitives used:** `ArchitectureCanvas` (controlled mode, 4 presets, Advanced drawer with three sub-groups, `renderPanel` with a Recharts "where the money went" bar chart and a detection strip), `TradeoffMatrix` (with `category`), `DesignDocCritique`, `ExerciseCard` (`estimate` + `mcq` + 3× `defend`).
- **Honesty rule:** Every constant (timeout rates, ambiguous share, user-retry share, settlement lag, thresholds) is **indicative**. Facts marked *(verified Dec 2026)* were read from the source in this session; *(unverified)* facts are from memory and must be checked before the matrix ships. The UI footnote says "indicative; verify against current docs". The simulator is a **closed-form steady-state model** (expected counts per hour) plus **one incident at t = 0**; it is not a discrete-event simulation.

---

## 1. The Mental Model (Executive Brief)

### Core problem
A payment crosses a trust boundary you don't control. Your service calls a PSP (Stripe, Adyen) over the network; the PSP talks to card networks and banks; the outcome comes back synchronously (maybe), asynchronously by webhook (at least once, unordered), and finally in a settlement report and a bank payout days later. Your system must guarantee three things that no single component provides:

| Guarantee | Threat | Mechanism |
|---|---|---|
| **Charge at most once per purchase** | Timeouts with unknown outcome; client and service retries; a crash between the PSP call and your DB write | A payment intent row written **before** the PSP call, an idempotency key derived from that intent (not from the HTTP attempt), and UNKNOWN as an explicit state resolved by querying the PSP |
| **Every cent accounted for** | Duplicate or reordered webhooks; fees, FX, refunds, chargebacks; manual fixes | Append-only **double-entry** ledger: every journal entry sums to zero, balances are derived, corrections are new entries, and clearing accounts must return to zero |
| **Agree with the outside world** | Anything the first two missed: PSP-side bugs, orphan charges, settlement differences | **Per-transaction reconciliation** of ledger ↔ PSP report ↔ bank settlement, daily or faster, with categorised breaks and an owner |

### Why naive solutions fail at scale
1. **"A timeout means it failed."** A 10 s timeout tells you nothing about whether the card was charged. Mark it FAILED and let the user click again with a new key, and every timeout that actually succeeded becomes a double charge; users who don't retry are charged with an order that says "failed". The answer is a third state, UNKNOWN/PENDING, resolved by querying the PSP with the same key or reference.
2. **"We send an idempotency key."** Which one? A key generated per HTTP attempt dedupes only that attempt's network retries. The key must identify the **purchase** (`payment_id`, created with the order), so any retry by the client, the service or a recovery sweeper returns the original result. Keys also expire: Stripe may prune v1 keys after 24 h and treats a reused pruned key as a new request *(verified)*; Adyen keeps them 7–14 days *(verified)*. A sweeper that retries a three-day-old payment is a new charge.
3. **"Call the PSP, then write the result."** A pod killed after the PSP call and before the DB write leaves an **orphan charge**: money taken, no row. Write the intent row (PENDING, with the key) first; a sweeper resolves PENDING rows older than N seconds by querying the PSP. That is M17's write-ahead/outbox idea, applied.
4. **"Webhooks tell us the status."** They arrive at least once and in no guaranteed order; Stripe even warns that two separate Event objects can describe the same change, and that `created` has one-second resolution, so don't use it for ordering *(verified)*. A handler that sets `status = event.type` lets a late `succeeded` overwrite `refunded`; one that posts money per event credits twice. Dedupe by event id (and by object id + type), and apply events through a **monotonic state machine** (or re-fetch the object).
5. **"Store the balance in a column."** A mutable balance with a one-sided transaction log can't prove itself: an extra credit and a missing debit leave no trace except a wrong number. Double-entry makes every movement two-sided (sum zero), balances derivable at any point in time, and errors visible as non-zero clearing/suspense accounts *(verified: Modern Treasury; Square Books; Stripe Ledger)*.
6. **"Finance reconciles monthly."** Monthly totals net out offsetting errors and are too late: a customer double-charged on the 2nd disputes long before the 30th, and the dispute fee and support cost dwarf the refund. Reconcile per transaction, daily or hourly, and treat fees and FX as explicit ledger entries, not "noise".

### The 3 trade-offs interviewers actually probe
1. **Synchronous answer vs correct answer.** *Mid-level:* "retry the PSP call until it succeeds". *Senior/Staff:* the checkout gets a fast PENDING when the PSP is slow or ambiguous; fulfilment waits for a resolved state (query or webhook). Retries reuse the purchase-scoped key, and a sweeper resolves UNKNOWN within the PSP's key window. You trade a few seconds of "processing" UX for zero double charges.
2. **Ledger design: mutable balance vs double-entry event log.** *Mid-level:* "a `balance` column with a transactions table". *Senior/Staff:* append-only journal entries that sum to zero, balances derived (or cached with a version), corrections as reversing entries, clearing accounts per flow that must net to zero, and hot accounts (a large merchant) split into sub-accounts or batched (M09's hot-row ceiling applies). Cross-shard wallet transfers go through a pending/in-transit account (saga, M17) or stay on one shard by design.
3. **Reconciliation: how often, at what grain, and who owns breaks.** *Mid-level:* "a nightly job compares totals". *Senior/Staff:* three-way match (ledger ↔ PSP transaction report ↔ bank settlement) per transaction id, breaks categorised (missing internal, missing external, amount mismatch, fee/FX), auto-resolved where safe, aged-break alerts, and a dollar-weighted data-quality score. Frequency is set by the dispute and key-retention windows, not by finance's calendar.

### Wallet transfers between shards (Alex Xu Vol 2 Ch 12; brief only)
A transfer between two wallets on different shards is a cross-service atomicity problem; M17 owns the mechanics. Options in order of preference: **co-locate** both legs when possible (one local transaction); else **two-step through an in-transit clearing account** (debit A → in-transit, then in-transit → B, each a local transaction keyed by `transfer_id`; the clearing account must return to zero, so a stuck transfer is visible); 2PC only inside a database that replicates its coordinator (Square's Books runs on Spanner *(verified)*); event sourcing (an ordered command log replayed deterministically) for reproducibility and audit. TigerBeetle's pending transfers reserve funds up front so the post step can't violate a balance limit *(verified)*.

---

## 2. Interactive Simulator Spec: "Payment Correctness Lab"

One canvas: **checkout clients** call the **payment service**, which writes the **payments DB + ledger** and calls the **PSP**. The PSP sends **webhooks** to a **webhook handler** and publishes a **settlement report**; a **reconciliation job** compares the ledger with the report. The user picks how keys are scoped, what a timeout means, how webhooks are applied and how often reconciliation runs, then breaks things: kill the PSP, partition payment service ↔ PSP, kill the payment service mid-flight, or take the webhook handler down for an hour.

Metrics show double charges, "charged but shown failed", orphan charges, webhook anomalies, ledger imbalance (and whether it is detectable), unreconciled dollars standing, detection delay and pending payments.

Fixed model assumptions (stated in the canvas description): failure rates are independent per payment; counts are expected values **per hour at steady state**; one anomaly = one payment's amount A out of place; an incident starts at t = 0 and lasts its stated duration.

### 2.1 Nodes

| id | label | kind | x | y | sublabel | failable |
|---|---|---|---|---|---|---|
| `client` | Checkout clients | client | 5 | 40 | `{λ}/s · {userRetry}% retry on error` | no |
| `api` | Payment service | service | 27 | 40 | `key: {keyScope} · timeout → {timeoutMode}` | yes |
| `db` | Payments DB + ledger | db | 27 | 82 | `double-entry` / `balance column` · `intent row {on/off}` | no |
| `psp` | PSP | external | 62 | 22 | `timeouts {t}% · key window 24 h` | yes |
| `wh` | Webhook handler | service | 62 | 62 | `{webhookMode}` | yes |
| `report` | Settlement report | storage | 88 | 22 | `T+1 · per transaction` | no |
| `recon` | Reconciliation job | service | 88 | 62 | `{reconMode}` | no |
| `sweeper` | PENDING sweeper | service | 45 | 82 | `queries PSP after 60 s` / `off` | no |

`height = 420`. Groups: `{ id: 'ours', label: 'Our system', x: 15, y: 25, w: 40, h: 72 }`, `{ id: 'psp-side', label: 'PSP', x: 55, y: 5, w: 43, h: 30 }`. `controls.nodeFailure = true`. `controls.partition = { label: 'Partition payment service ↔ PSP', severs: ['e-api-psp'] }`. `controls.qps = { min: 10, max: 2000, initial: 100, step: 10, unit: 'payments/s' }`.

### 2.2 Edges

| id | from → to | async | label |
|---|---|---|---|
| `e-client-api` | client → api | no | `{λ}/s · {retries}/h retries` |
| `e-api-db` | api → db | no | `intent row → result` / `result only (after PSP call)` |
| `e-api-psp` | api → psp | no | `charge · key {keyScope}`; rose `{doubles}/h double` |
| `e-sweeper-psp` | sweeper → psp | yes | `status query · {pending} pending` (idle when intent off) |
| `e-sweeper-db` | sweeper → db | yes | `resolve PENDING` |
| `e-psp-wh` | psp → wh | yes | `{events}/s · dup {dupEv}/h · reordered {reorderEv}/h` |
| `e-wh-db` | wh → db | yes | `{applied}`; rose `{doublePosts}/h posted twice` |
| `e-psp-report` | psp → report | yes | `T+1` |
| `e-report-recon` | report → recon | yes | `{reconMode}` |
| `e-db-recon` | db → recon | yes | `ledger extract`; rose `{breaks}/h breaks` |

Node health: `api` down when killed; `psp` down when killed, `degraded` when t ≥ 2%; `wh` down when killed, `critical` when double posts or wrong statuses > 0; `db` `critical` when ledger imbalance > 0 and single-entry ("undetectable"), `degraded` when imbalance > 0 and double-entry ("clearing ≠ 0"); `recon` `critical` when anomalies are written off (monthly totals below threshold), `degraded` when detection delay > 24 h; `sweeper` `degraded` while resolving an incident backlog.

### 2.3 Controls (always visible: 5)

| # | Control | Type | Range / options | Default |
|---|---|---|---|---|
| 1 | Payments/s λ | built-in `qps` slider | 10 – 2,000 | 100 |
| 2 | Idempotency key scope | Segmented | `None` · `Per HTTP attempt` · `Per payment` | Per payment |
| 3 | On PSP timeout | Segmented | `Mark failed (user retries)` · `Auto-retry` · `PENDING + status query` | PENDING + status query |
| 4 | Webhook handling | Segmented | `Apply in arrival order` · `Dedupe by event id` · `Dedupe + state machine` | Dedupe + state machine |
| 5 | Reconciliation | Segmented | `Monthly totals` · `Daily per transaction` · `Hourly per transaction` | Daily per transaction |

### 2.4 Advanced drawer (`<details>`, collapsed; three sub-groups)

**Payment path**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Write intent row before PSP call (+ sweeper) | Toggle | on / off | on | Orphan charges, crash path |
| PSP timeout rate t | Slider (%) | 0.1, 0.5, 2, 10 | 0.5 | Timeouts |
| Crash between PSP call and DB write c | Slider (%) | 0.01, 0.05, 0.5, 1 | 0.05 | Orphans |
| Average amount A | Slider ($) | 20, 50, 200 | 50 | All $ figures |
| PSP outage / partition duration Tp | Slider | 60 s, 5 min, 30 min | 5 min | Incident on `psp` kill or partition |

**Webhooks**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Duplicate delivery rate d | Slider (%) | 0.1, 1, 5 | 1 | Double posts |
| Refund rate r | Slider (%) | 0.5, 2, 5 | 2 | Reorder exposure |
| Reorder rate o | Slider (%) | 0.1, 1, 5 | 1 | Wrong final status |
| Webhook handler down Tw | Slider | 10 min, 1 h, 6 h | 1 h | Incident on `wh` kill |

**Ledger & reconciliation**

| Control | Type | Range / options | Default | Used by |
|---|---|---|---|---|
| Ledger model | Segmented | `Balance column (single-entry)` · `Double-entry (clearing accounts)` | Double-entry | Detection of internal anomalies |
| Write-off threshold (monthly totals) | Slider (%) | 0.1, 0.5, 1 | 0.5 | Whether totals mode finds anything |

### 2.5 State rules and math (pure, deterministic, bounded)

`simulate = makeSimulate(params)` memoized on params. Every output passes through `finite()`. Counts are expected values; display rounds (`<1` shown as `<1`; ≥ 1 M as `1.2M`; dollars as `$1.30M`).

**Constants (indicative)**
```
HOUR          = 3600
AMBIG         = 0.5     // share of timed-out calls that actually charged (partition / slow PSP)
AMBIG_DOWN    = 0.1     // share when the PSP itself is down (most requests never processed)
USER_RETRY    = 0.6     // share of users who click "pay" again after an error
K_EV          = 2       // webhook events per payment (e.g. payment_intent.succeeded + charge.succeeded)
QUERY_S       = 60      // sweeper queries PENDING rows older than this
PSP_LAT_S     = 0.8     // PSP call duration (in-flight window when the payment service is killed)
REPLAY_REORDER = 0.3    // share of refund pairs reordered when a webhook backlog is replayed
INTERNAL_DETECT_H = 0.1 // double-entry: non-zero clearing alarm fires within ~6 min
SETTLE_LAG_H  = 24      // settlement report arrives T+1
RECON_DELAY_H = { hourly: 0.5 + 1, daily: 12 + SETTLE_LAG_H, monthly: 360 + SETTLE_LAG_H }   // half a period + data lag
WRITE_OFF_CAP_H = 720   // "never found" exposure capped at 30 days of accumulation
```

**Step 0: volume**
```
N    = λ·HOUR                    // payments/h
VOL$ = N·A                       // $/h (floor: λ ≥ 10, A ≥ 20 → VOL$ ≥ 720,000)
```

**Step 1: timeouts (steady state, per hour)**
```
T = N·t;  S = T·AMBIG            // S = timed out but actually charged
mark-failed:
  retries          = T·USER_RETRY
  doublesTimeout   = keyScope == 'per-payment' ? 0 : S·USER_RETRY      // retry with a new (or no) key = new charge
  chargedShownFailed = S·(1 − USER_RETRY)                              // charged, order says failed, user gave up
auto-retry:
  doublesTimeout   = keyScope == 'per-payment' ? 0 : S                 // service retry creates a second charge
  chargedShownFailed = 0
pending-query:
  doublesTimeout = 0; chargedShownFailed = 0
  pendingNow     = T·QUERY_S/HOUR                                      // payments sitting in PENDING at any instant
```

**Step 2: crash between PSP call and DB write**
```
C = N·c
intent on:  orphans = 0; doublesCrash = 0            // sweeper finds the PENDING row and queries the PSP
intent off: per-payment key → orphans = C·(1 − USER_RETRY); doublesCrash = 0   // retriers get the original charge back
            none / per-attempt → orphans = C;           doublesCrash = C·USER_RETRY  // retriers charged twice (subset of orphans' customers)
```
(`doublesCrash` is a count of customers; dollars are counted once via `orphans`.)

**Step 3: webhooks**
```
E          = N·K_EV
dupEv      = E·d                               // duplicate deliveries
reorderEv  = N·r·o                             // refund event overtaken by a late success event
arrival:   doublePosts = N·d   ; wrongStatus = reorderEv      // a duplicate "succeeded" posts money again
dedupe-id: doublePosts = 0     ; wrongStatus = reorderEv
dedupe+SM: doublePosts = 0     ; wrongStatus = 0
```

**Step 4: anomalies, ledger and reconciliation**
```
external$/h = A·(doublesTimeout + chargedShownFailed + orphans)   // only PSP data reveals these
internal$/h = A·(doublePosts + wrongStatus)                       // our own books disagree with themselves
anom$/h     = external$ + internal$
share       = anom$ / VOL$

delayExt = RECON_DELAY_H[recon]
delayInt = ledger == 'double-entry' ? INTERNAL_DETECT_H : delayExt
writtenOff = recon == 'monthly' && share < threshold          // totals within threshold → nothing investigated
standing$  = writtenOff ? anom$·WRITE_OFF_CAP_H                // label "written off (30-day exposure)"
                        : external$·delayExt + internal$·delayInt   // Little's law: $ in error at any instant
detectable = ledger == 'double-entry' ? 'clearing ≠ 0 alarm' : (writtenOff ? 'never' : 'at reconciliation')
```

**Step 5: incidents at t = 0**
```
PSP killed for Tp:      Tinc = λ·Tp; Sinc = Tinc·AMBIG_DOWN; apply Step 1 rules to (Tinc, Sinc) as one-shot counts
Partition api ↔ PSP:    Tinc = λ·Tp; Sinc = Tinc·AMBIG;      same rules; pending-query → pendingInc = Tinc, resolved Tp + QUERY_S after heal
Payment service killed: inflight = λ·PSP_LAT_S
                        intent on → resolved by sweeper within QUERY_S; orphans 0
                        intent off → orphansInc = inflight (all charged-or-not unknown; count AMBIG·inflight charged, display "≈")
Webhook handler down Tw: backlog = λ·Tw·K_EV (PSP retries for up to 3 days, so nothing lost)
                        arrival / dedupe-id → wrongStatusInc = λ·Tw·r·REPLAY_REORDER   // replayed refund pairs out of order
                        dedupe+SM → 0
                        fulfilmentDelayed = λ·Tw orders (if fulfilment waits on the webhook; text only)
```

**Bounds at slider extremes.** `λ = 2,000`, `t = 10%`, auto-retry, key none: `S = 7.2 M·0.1·0.5 = 360,000/h` doubles; `anom$ = 360,000·200 = $72M/h` at A = $200 (display `$72.0M/h`). `standing$` with monthly totals and share ≥ threshold: `external$·384 h` ≤ `$27.6B`; display caps at `>$1B` with label `(saturated)`. `share` denominator ≥ $720,000/h. `t = 0.1%`, `c = 0.01%` → small but non-zero. No division by user inputs other than `VOL$` (floored). All counts are linear in λ and bounded by the slider ranges.

### 2.6 Metrics row (`CanvasMetric[]`, ≤ 8)

| Label | Value | Tone |
|---|---|---|
| Double charges | `{doublesTimeout + doublesCrash}/h` (+ `{inc} in incident`) | ok 0, bad > 0 |
| Charged, shown failed / orphan | `{chargedShownFailed}/h · {orphans}/h orphan` | ok both 0, bad otherwise |
| Webhook anomalies | `{doublePosts}/h posted twice · {wrongStatus}/h wrong status` | ok both 0, warn dupEv > 0 & both 0 ("absorbed"), bad otherwise |
| Pending (unknown outcome) | `{pendingNow} now` / `n/a` | ok < 100, warn otherwise |
| Money out of place | `{anom$}/h · {share}% of volume` | ok 0, warn < 0.1%, bad ≥ 0.1% |
| Detection | `{detectable} · {delay}` | ok ≤ 1.5 h, warn ≤ 36 h, bad > 36 h or never |
| Unreconciled $ standing | `{standing$}` / `{x} written off (30-day exposure)` | ok 0, warn < $100k, bad otherwise |
| Incident | `{Tinc} timed out · {doublesInc} double · {pendingInc} pending` / `none` | ok none, warn pending only, bad doubles/orphans |

Tooltips: `S = timeouts × 50% that actually charged`, `double = S × user retry (key not per payment)`, `orphan = crash between PSP call and DB write without an intent row`, `standing = $/h in error × detection delay (Little's law)`, `written off = monthly totals within threshold`.

### 2.7 `renderPanel`
**Where the money went** (Recharts horizontal stacked bar, one bar per reconciliation mode: `Monthly totals`, `Daily`, `Hourly`): `simulate` evaluated for each mode with the current params (pure; memoized). Stacks = standing $ by class: `double charges`, `charged/shown failed`, `orphans`, `posted twice`, `wrong status`. The current mode's bar is `sky`-outlined; `written off` bars use `rose`. Log scale with floor $1. Under the chart a **detection strip** (plain JSX chips): for each anomaly class, `found by: clearing alarm / reconciliation / customer dispute / never`. All values through `finite()`; no animation under `prefers-reduced-motion`.

### 2.8 Events (each failure explains why)
- Timeout marked failed: `{T}/h PSP calls time out. About half of those actually charged the card ({S}/h). The order is marked FAILED, so {retries}/h users click pay again{keyScope != 'per-payment' ? ' with a new key: {doublesTimeout}/h are charged twice' : ' and the same key returns the original charge'}; {chargedShownFailed}/h who don't retry are charged for an order that says failed.`
- Auto-retry without a purchase-scoped key: `The service retries timed-out charges. Each retry carries a {none ? 'missing' : 'fresh per-attempt'} key, so the PSP sees a new request: {doublesTimeout}/h double charges. Derive the key from the payment id created with the order.`
- PENDING + query: `Timed-out payments become PENDING ({pendingNow} at any moment). The sweeper asks the PSP for the outcome after {QUERY_S} s using the same key or reference. No double charges; checkout shows "processing" for about a minute.`
- Orphans: `In {c}% of payments the pod dies after the PSP charged and before the DB write. With no intent row there is nothing to sweep: {orphans}/h charges exist only at the PSP until reconciliation finds them{doublesCrash > 0 ? '; {doublesCrash}/h customers who retried were charged twice' : ''}.`
- Intent row on: `Each payment row (PENDING, with its key) is written before the PSP call, so a crash leaves a PENDING row the sweeper resolves. This is M17's write-ahead record applied to an external API.`
- Key window: (whenever sweeper on) `The sweeper must resolve PENDING rows inside the PSP's idempotency window (Stripe may prune keys after 24 h; Adyen keeps them 7–14 days). After that, a retry with the same key is a new charge: query, don't retry.`
- Webhook duplicates applied: `{dupEv}/h events are delivered twice and the handler applies them again: {doublePosts}/h payments posted to the ledger (or fulfilled) twice. Record processed event ids; Stripe can also send two distinct events for one change, so dedupe on object id + type too.`
- Webhook reorder: `Stripe doesn't guarantee event order. {wrongStatus}/h refunded payments are overwritten back to "succeeded" by a late event. Apply events through a state machine that only moves forward (refunded never returns to succeeded), or re-fetch the object.`
- Ledger single-entry: `The balance column changes in place and nothing has to sum to zero, so {internal$}/h of internal errors are invisible until an outside comparison catches them.`
- Ledger double-entry: `Each movement is a journal entry whose lines sum to zero. A payment posted twice leaves the clearing account non-zero; the alarm fires in minutes, not at reconciliation.`
- Written off: `Monthly reconciliation compares totals. Errors are {share}% of volume, under the {threshold}% threshold, so they're booked as fees/FX noise: {standing$} over 30 days is never investigated, including double charges customers will dispute.`
- Recon delay: `Breaks are found {delayExt} h after they happen on average ({recon}). {standing$} is in error at any moment. Customers who see a double charge often dispute before a refund arrives; daily or hourly matching refunds them first.`
- PSP down / partition: `PSP {down/unreachable} for {Tp}: {Tinc} calls time out, ≈{Sinc} of them charged. {per timeout mode: doubles / pending, resolved {Tp + QUERY_S} s after recovery}.`
- Payment service killed: `{inflight} charges were in flight. {intent on ? 'Their PENDING rows are resolved by the sweeper within 60 s.' : '≈{AMBIG·inflight} charged cards have no row anywhere in our system.'}`
- Webhook handler down: `{backlog} events queue at the PSP (retried for up to 3 days, so nothing is lost). {fulfilmentDelayed} orders wait for fulfilment. {SM ? 'The state machine absorbs the out-of-order replay.' : 'On replay, {wrongStatusInc} refund pairs arrive out of order and refunded payments flip back to paid.'}`

### 2.9 Failure presets (buttons above the canvas; each sets canvas state + params, resets all else to defaults)

Default baseline *(computed with 2.5, indicative)*: λ 100 · key per payment · PENDING + query · dedupe + SM · daily · intent on · double-entry → 0 double charges, 0 orphans, 7,200 duplicate webhook deliveries/h absorbed, 30 payments PENDING at any instant, $0 standing.

| Preset (name) | Real incident / trap | Settings | What the user sees *(computed, indicative)* |
|---|---|---|---|
| **Timed out, so we charged again** | Unknown outcome treated as failure (Airbnb's double-payment motivation; Shopify tip 6) | λ 200 · t 2% · On timeout `Mark failed` · key `Per HTTP attempt` · rest default | 14,400 timeouts/h, **4,320 double charges/h**, **2,880 charged-but-failed/h**, **$360,000/h** out of place (1.0% of volume), **$12.96M standing** at daily recon. Key `Per payment` → doubles 0, charged-but-failed still 2,880/h. `PENDING + query` → 0 and 240 pending. |
| **Charged, then the pod died** | Crash between PSP call and DB write | intent **off** · c 0.5% · key `Per HTTP attempt` · kill `api` · rest default | **1,800 orphan charges/h** (1,080/h of those customers charged twice), $90,000/h, **$3.24M standing**; the kill adds ≈ 40 charged cards with no row (80 in flight). Key `Per payment` → 720 orphans/h, 0 doubles. Intent **on** → 0 orphans; kill resolved in 60 s. |
| **Refunded, then paid again** | Webhooks duplicated and out of order (Stripe docs: no ordering guarantee; 3-day retries) | Webhook `Apply in arrival order` · d 5% · r 5% · o 5% · kill `wh` · Tw 1 h · rest default | **18,000 double posts/h**, **900 wrong statuses/h**; the 1-hour outage replays 720,000 events and **5,400 refunded orders flip back to paid**. Double-entry clearing alarm fires in ~6 min. `Dedupe by event id` → 0 double posts, 900/h + 5,400 wrong. `Dedupe + state machine` → 0. |
| **Off by 0.24%: written off** | Monthly totals reconciliation + single-entry balance column | λ 100 · recon `Monthly totals` · ledger `Balance column` · On timeout `Mark failed` · key per payment · t 1% · Webhook `Dedupe by event id` · o 2% · r 2% · rest default | 720 charged-but-failed/h + 144 wrong statuses/h = **$43,200/h, 0.24% of volume, under the 0.5% threshold → $31.1M over 30 days written off**, detection `never`. `Daily per transaction` + `Double-entry` → $1.30M standing, found within 36 h (internal errors within 6 min). |

(Reachable without a preset: **partition api ↔ PSP** at defaults → 30,000 timeouts, ≈ 15,000 charged, all PENDING and resolved 6 min after start; under `Mark failed` + per-attempt key → 9,000 double charges in one incident.)

Reset (built-in) calls `onReset` to restore defaults. Presets show a one-line caption under the buttons.

---

## 3. Cloud & Open-Source Deep Comparison (`<TradeoffMatrix />`)

`category` values: `PSP`, `Ledger store`. Providers: `aws`, `azure`, `gcp`, `oss`. **Deliberate deviation:** PSPs are third-party SaaS, not cloud or OSS; they use provider `oss` so the filter still works, and the footnote says "PSP rows are SaaS, filed under OSS". Facts marked *(verified Dec 2026)* were read in this session; everything else is *(unverified)*. No prices in cells.

Different axis from earlier matrices: M17 matrixed DynamoDB transactions, Spanner and Postgres on **atomic scope / coordinator failure**; M09 on isolation. Here rows are compared on **idempotency window, event ordering, immutability/audit, and hot-account behaviour**: what a payments ledger needs.

### 3.1 Criteria

| key | label | kind | unit | higherIsBetter | description |
|---|---|---|---|---|---|
| `model` | What it is | text | | | PSP API, ledger database, or ledger feature |
| `idem` | Idempotency / dedup | text | | | Key or id mechanism and how long it is honoured |
| `events` | Async outcome & ordering | text | | | Webhooks/streams: delivery and ordering guarantees |
| `audit` | Immutability / audit | text | | | Append-only, history, tamper evidence |
| `gotcha` | Operational gotcha | text | | | The thing that bites in production |
| `correct` | Correctness support | rating | | true | 5 = the store enforces ledger invariants for you |
| `ops` | Ease of running | rating | | true | 5 = nothing to run |

### 3.2 Options (values; `notes` in 3.3)

| id | name | provider | category | model | idem | events | audit | gotcha | correct | ops |
|---|---|---|---|---|---|---|---|---|---|---|
| `stripe` | Stripe (PaymentIntents) | oss | PSP | PSP API, auth + capture | `Idempotency-Key` ≤ 255 chars; v1 keys prunable after 24 h; params must match; saves first result incl. 500s *(verified)* | Webhooks at least once, **unordered**, retried up to 3 days live *(verified)* | Events immutable after creation *(verified)* | Pruned key reused = new charge; concurrent same-key request not saved, retry *(verified)* | 3 | 5 |
| `adyen` | Adyen | oss | PSP | PSP API | `idempotency-key` ≤ 64 chars, valid 7–14 days; concurrent dup → 422/409 code 704 *(verified)* | Notifications at least once *(unverified details)* | n/a | Retry only when `transient-error: true` *(verified)* | 3 | 5 |
| `braintree` | Braintree / PayPal | oss | PSP | PSP API | Idempotency in GraphQL API *(unverified specifics)* | Webhooks *(unverified)* | n/a | Verify per-API idempotency coverage *(unverified)* | 3 | 5 |
| `aurora-pg` | Aurora PostgreSQL (double-entry schema) | aws | Ledger store | Relational ledger you design | Unique `(idempotency_key)` / `transfer_id` constraint | Via outbox/CDC (M17) | Append-only by convention + pgAudit *(unverified)* | AWS's recommended landing for retired QLDB *(verified via search)*; hot merchant row = M09 ceiling | 3 | 4 |
| `qldb` | Amazon QLDB (retired) | aws | Ledger store | Journal DB with digests | — | Journal stream | Cryptographic journal *(unverified)* | **End of support 31 Jul 2025**; migrate *(verified via search)* | 1 | 1 |
| `ddb-ledger` | DynamoDB as ledger | aws | Ledger store | KV with conditional writes | Conditional put on `transfer_id` | Streams (per-item, not per-txn atomic; see M17) | No built-in immutability *(unverified)* | Hot account item ⇒ partition throughput limit (M01) | 2 | 5 |
| `azure-sql-ledger` | Azure SQL ledger tables | azure | Ledger store | SQL tables with tamper evidence | Your constraints | Your outbox | Append-only or updatable ledger tables; SHA-256 Merkle digests to immutable Blob / Confidential Ledger *(verified)* | Detects tampering, doesn't prevent it; ledger DB can't revert to regular *(verified)* | 3 | 4 |
| `azure-cl` | Azure Confidential Ledger | azure | Ledger store | Append-only, TEE-backed log *(unverified)* | — | — | Tamper-proof receipts *(unverified)* | A digest store, not your accounting DB *(unverified)* | 2 | 4 |
| `spanner` | Spanner (Square Books-style) | gcp | Ledger store | Relational, external consistency | Your constraints | Change streams *(unverified)* | Append-only journal + book entries by schema *(verified, Square)* | Avoid monotonic hot keys: UUIDs, interleaving *(verified, Square)* | 4 | 4 |
| `tigerbeetle` | TigerBeetle | oss | Ledger store | Purpose-built debit/credit DB | Transfer id unique; `exists` on replay *(unverified)* | — | Immutable transfers *(unverified)* | Pending transfers reserve funds; post/void/expire once *(verified)*; batch API shapes client design | 5 | 2 |
| `pg-ledger` | Postgres double-entry (self-run) | oss | Ledger store | Journal + lines + derived balances | Unique keys | Outbox/CDC | Revoke UPDATE/DELETE; triggers enforce sum = 0 *(design, unverified)* | Balance cache + version per account needed for reads | 3 | 2 |

### 3.3 Notes (expandable per row; render all)

- **Stripe:** v1 saves the status code and body of the first request after endpoint execution begins, including `500`s; parameters are compared on reuse and mismatches error; keys can be pruned once ≥ 24 h old and a reused pruned key creates a new request; validation failures and requests that conflict with a concurrently executing request are not saved and may be retried *(verified)*. Webhooks: live-mode retries up to 3 days with exponential backoff; ordering not guaranteed; dedupe by event id and, because two Event objects can be generated for one change, by `data.object.id` + `event.type`; return `2xx` before slow logic and process asynchronously *(verified)*. Online card authorizations are typically held 7 days (Visa MIT 4 days 18 h); expired authorizations are cancelled; partial capture releases the rest *(verified)*: an authorize-now/capture-at-pivot saga must capture inside that window.
- **Adyen:** key in the `idempotency-key` header, max 64 chars, valid 7–14 days; a duplicate arriving while the first is in progress returns 422/409 with code 704; retry only when the response carries `transient-error: true`; 503/703 is transient *(verified)*.
- **Braintree / PayPal:** idempotency is documented for the GraphQL API *(search result, details unverified)*.
- **Aurora PostgreSQL:** AWS's migration guidance moves QLDB ledgers to Aurora PostgreSQL *(verified via search snippet; blog not read)*. Enforce double-entry with a journal table, a lines table and a deferred constraint/trigger that lines per journal sum to zero *(design pattern)*.
- **Amazon QLDB:** end of support 31 Jul 2025 *(verified via AWS docs snippet)*. Kept as a cautionary row: don't pick a niche managed ledger without an exit plan.
- **DynamoDB as ledger:** conditional writes on `transfer_id` give dedup; a merchant account receiving every sale is a hot item (M01 limits apply; not re-matrixed). Use sub-accounts or batch postings.
- **Azure SQL ledger:** updatable ledger tables keep prior row versions in a history table; append-only ledger tables block UPDATE/DELETE; rows are hashed into a Merkle tree per transaction and blocks are chained; database digests go to immutable Blob storage or Azure Confidential Ledger; verification recomputes hashes and reports tampering but cannot prevent someone with file access from editing data *(verified)*.
- **Azure Confidential Ledger:** a managed append-only store used as a digest sink *(unverified details)*.
- **Spanner:** Square's Books keeps books (mutable balance + version), journal entries and book entries (append-only); every journal entry sums to zero; corrections are new entries; ~20 TB run by a team of three at the time; UUIDs and interleaved tables to avoid hotspots *(verified, 2019)*.
- **TigerBeetle:** a pending transfer moves the amount into `debits_pending`/`credits_pending`; it is resolved once by post (possibly a smaller amount, the rest returns), void, or expiry after a timeout in seconds; balance limits like `debits_must_not_exceed_credits` are checked when the pending transfer is created *(verified)*. Max transfers per batch (≈ 8,189) *(unverified, from memory)*.
- **Postgres double-entry (self-run):** revoke UPDATE/DELETE on journal tables; corrections are reversing entries; cache balances per account with a version for reads; for the hot merchant, M09's `1000/T` ceiling applies, so post to N sub-accounts and roll up.

Footnote: `Indicative; verify against current vendor docs. PSP rows are SaaS, filed under OSS for filtering. "Verified Dec 2026" means read from vendor documentation or a cited reading on the build date; (unverified) cells need a check. Ratings are relative within this table.`

---

## 4. AI-Systems Angle (concise; render in the Cloud & AI tab)

- **Prepaid credits for LLM APIs are a wallet.** A streaming request reserves `max_tokens × price` as a **pending transfer**, posts the actual tokens on completion and voids the rest (TigerBeetle's two-phase model). A crashed stream must expire its hold, not leave credits locked; a retried request must reuse the request's key, not charge twice.
- **Usage metering vs provider invoices is reconciliation.** Per-request token records (your ledger) against the model provider's invoice and the customer's bill: match per request id daily; categorise breaks (missing usage, price-version mismatch, cached-token discounts) instead of writing off a 0.3% drift. (M17 put "balance + usage event" in one transaction; this is the external check.)
- **Agents that pay are clients with retries.** An agent tool call `pay_invoice` will be retried by the planner on timeout. Give each tool call a key derived from the plan step, return PENDING on ambiguity, and require a status query before any retry, exactly like the payment service.
- **GPU marketplace payouts are pay-outs.** Credits earned by providers (compute, data labelling) flow through a clearing account per payout batch; the batch clears to zero or it doesn't go out.

---

## 5. Flawed Design Doc Exercise

### 5.1 The RFC (≈300 words; render with `DesignDocCritique`, `storageKey: 'mastery-18-payments-ledger-rfc'`)

```ts
doc: {
  title: 'RFC-913: Wallet top-ups and seller payouts',
  author: 'Daniel Okafor, Marketplace Payments',
  status: 'In review',
  date: '2026-12-05',
  reviewers: ['Finance Engineering', 'Risk', 'Platform'],
  sections: [
    { heading: 'Context', blocks: [{ type: 'p', content: [
      'Buyers top up a wallet with a card through Stripe and spend the balance across sellers. ',
      'Sellers are paid out weekly from their wallet balance. ',
      'We expect 150 top-ups per second at peak and about 2 million wallets in the first year.'
    ]}]},
    { heading: 'Top-up flow', blocks: [{ type: 'p', content: [
      'The wallet service creates a PaymentIntent and confirms it with the card from the client. ',
      { text: 'Each confirm call generates a new UUID idempotency key; if Stripe does not answer within 10 seconds we mark the top-up FAILED and the app shows a "try again" button. ', flawId: 'timeout-failed-new-key' },
      'Successful top-ups are shown in the app immediately.'
    ]}]},
    { heading: 'Webhooks', blocks: [{ type: 'p', content: [
      'Stripe webhooks keep our records current for refunds and disputes. ',
      { text: 'The handler updates the top-up row so its status equals the latest event type received, and credits the wallet whenever a payment_intent.succeeded event arrives. ', flawId: 'webhook-last-write-wins' },
      'The handler returns 200 after the database update.'
    ]}]},
    { heading: 'Balances', blocks: [{ type: 'p', content: [
      'Each wallet has one row with a balance column in Postgres. ',
      { text: 'Top-ups, purchases and payouts increment or decrement that balance in place, and a wallet_transactions table stores one row per change with the amount and a direction flag for the history screen. ', flawId: 'single-entry-balance' },
      'Balance updates use SELECT FOR UPDATE on the wallet row.'
    ]}]},
    { heading: 'Reconciliation', blocks: [{ type: 'p', content: [
      'Finance needs to sign off the books every month. ',
      { text: 'On the first business day of each month a job compares our total captured amount with Stripe\'s payout total, and differences under 0.5% are booked as fees and FX. ', flawId: 'monthly-totals-writeoff' },
      'Larger differences open a ticket for Finance Engineering.'
    ]}]}
  ]
}
```
(Word count ≈ 300. Plain segments are kept similar in length to the flaw segments so no sentence stands out. The `SELECT FOR UPDATE` sentence is correct and deliberately plain: the flaw is the missing invariant, not a race.)

### 5.2 Flaws and Staff-level review comments

| id | severity | category | location | Flaw |
|---|---|---|---|---|
| `timeout-failed-new-key` | critical | Unknown outcome | Top-up flow, sentence 2 | Key per attempt + timeout = FAILED: every timed-out call that actually charged becomes a double charge when the user retries, or a charged-but-failed top-up when they don't |
| `webhook-last-write-wins` | critical | Webhook semantics | Webhooks, sentence 2 | Status = latest event received and a credit per `succeeded` event: duplicates credit twice, reordering flips refunded back to succeeded |
| `single-entry-balance` | major | Ledger design | Balances, sentence 2 | Mutable balance with one-sided history: no sum-to-zero invariant, no clearing accounts, balances not derivable, errors invisible |
| `monthly-totals-writeoff` | major | Reconciliation | Reconciliation, sentence 2 | Monthly totals with a 0.5% write-off: offsetting errors cancel, real errors hide under the threshold, and customers dispute before anyone looks |

**Comments (Staff reviewer; `fix` is the collapsible "Suggested fix"):**

1. **`timeout-failed-new-key`:** "A 10-second timeout doesn't mean the charge failed; often it means we didn't hear that it succeeded. Because each confirm generates a new key, the 'try again' button is a brand-new charge: the key protects one HTTP call, not the top-up. Users who retry are charged twice; users who don't are charged for a top-up we show as failed and never credit. At 150/s, a 0.5% timeout rate with half of those actually charged is ~32,000 bad top-ups a day at peak rate." **Fix:** "Create the top-up row (PENDING) with a key derived from its id before calling Stripe, and send that key on every confirm, client retry and sweeper call. On timeout keep it PENDING, show 'processing', and resolve by retrieving the PaymentIntent; only a definite decline is FAILED. Resolve PENDING rows well inside Stripe's 24-hour key window."
2. **`webhook-last-write-wins`:** "Stripe delivers events at least once and doesn't guarantee order. A duplicate `payment_intent.succeeded` credits the wallet a second time, and a late `succeeded` after `charge.refunded` sets the row back to succeeded while the money has gone back to the card. Returning 200 after the DB update also means slow writes cause timeouts, which cause more redeliveries." **Fix:** "Store processed event ids (and object id + type) in an inbox table in the same transaction as the effect. Drive status through a state machine that only moves forward (PENDING → SUCCEEDED → REFUNDED/DISPUTED), or re-fetch the PaymentIntent and apply its current state. Post the wallet credit once, keyed by the PaymentIntent id. Acknowledge fast and process from a queue."
3. **`single-entry-balance`:** "A balance column plus a history table with a direction flag is single-entry bookkeeping. Nothing forces the history to sum to the balance, so a double credit or a missed payout debit just becomes a wrong number nobody can explain. You can't answer 'what was this seller's balance last Tuesday' without replaying rows that were never constrained to be complete." **Fix:** "Use double-entry: every movement is a journal entry with lines that sum to zero across accounts (buyer wallet, seller wallet, Stripe clearing, fees, payouts in transit). Journal tables are append-only; corrections are reversing entries; the balance column becomes a cache with a version derived from lines. Alert whenever a clearing account isn't zero after its flow completes."
4. **`monthly-totals-writeoff`:** "Totals hide offsetting errors and anything under 0.5% of volume: at our volume that's millions a month that nobody investigates, including double charges that customers will dispute weeks before the 1st. Fees and FX are known per transaction from Stripe's reports and shouldn't be a plug." **Fix:** "Reconcile per transaction, daily (or hourly from the API): ledger ↔ Stripe balance transactions ↔ bank payouts. Book fees and FX as explicit ledger lines. Categorise breaks (missing internal, missing at Stripe, amount mismatch), auto-resolve the safe ones, page on aged or high-dollar breaks, and report a dollar-weighted completeness score to Finance."

(Flaw numbers are indicative; recompute them in the review text if RFC inputs change.)

---

## 6. Interview Drills & Back-of-the-Envelope Calculator

### 6.1 Estimation exercise (`kind: 'estimate'`, id `mastery-18-payments-ledger-correctness-sizing`, difficulty `core`)

**Prompt:** "A marketplace processes payments averaging 120/s (peak 400/s), average $40. The current design marks PSP timeouts as failed and generates a new idempotency key per attempt; it calls the PSP before writing anything to its DB; reconciliation compares monthly totals with a 0.5% write-off. Size the damage per day at the average rate."

**Givens:** 120 payments/s average · A = $40 · PSP timeout rate 0.5% · half of timeouts actually charged · 60% of users retry after an error · crash between PSP call and DB write 0.02% · 2 webhook events/payment, 1% delivered twice · daily reconciliation would find breaks 36 h later on average.

| Input id | Label | Unit | Answer | Tolerance | Hint |
|---|---|---|---|---|---|
| `doubles` | Double charges per day from timeouts | charges | 15,552 | 1.2 | `120 × 86,400 × 0.5% × 50% × 60%`. |
| `shownFailed` | Charged but shown failed per day | payments | 10,368 | 1.2 | Same chain with the 40% who don't retry. |
| `orphans` | Orphan charges per day (no DB row) | charges | 2,074 | 1.2 | `payments/day × 0.02%`. |
| `dupWebhooks` | Duplicate webhook deliveries per day | events | 207,360 | 1.2 | `payments/day × 2 × 1%`. |
| `share` | Anomalies as % of volume | % | 0.27 | 1.3 | `(doubles + shown failed + orphans) × $40 ÷ (payments/day × $40)`. |
| `standing` | $ in error at any moment with daily per-transaction recon | $ | 1,680,000 | 1.3 | Little's law: anomaly $/day × 1.5 days. |

**Solution (step-by-step check):**
1. Payments/day: `120 × 86,400 = 10,368,000`. Timeouts `× 0.5% = 51,840`; actually charged `× 50% = 25,920`.
2. Double charges: `25,920 × 60% = 15,552/day`. Charged but shown failed: `25,920 × 40% = 10,368/day`.
3. Orphans: `10,368,000 × 0.02% ≈ 2,074/day`.
4. Duplicate deliveries: `10,368,000 × 2 × 1% = 207,360/day`. Harmless with an inbox; each one is a double credit without it.
5. Anomalies: `15,552 + 10,368 + 2,074 = 27,994` payments × $40 = **$1.12M/day**, **0.27%** of the $414.7M/day volume: under the 0.5% threshold, so monthly totals write off ~**$33.6M** a month.
6. Daily per-transaction recon: `$1.12M × 1.5 days ≈ $1.68M` in error at any moment, every item found and refunded within ~36 h.
7. Sanity (not graded): a purchase-scoped key removes the 15,552 doubles; PENDING + query removes the 10,368; an intent row + sweeper removes the 2,074. What remains for reconciliation is PSP-side error, which is what it is for.

### 6.2 Defend exercises (`kind: 'defend'`; ids prefixed `mastery-18-payments-ledger-`; `minWords` 80)

**D1: `unknown-outcome` (difficulty `staff`), "The PSP call timed out. What is the state of the payment?"** Prompt: "Checkout calls the PSP to capture $230. After 10 s the client library throws a timeout. The customer is staring at a spinner. What does your system record, what does the customer see, and what happens next, including if your pod dies right now?" Rubric:
- *Name the state:* "Unknown, not failed: the capture may have succeeded" / mid: "mark it failed and let them retry" / red flag: "retry immediately with a new request".
- *Key scope:* "Key derived from the payment id written before the call; every retry by client, service or sweeper reuses it".
- *Resolution:* "Keep PENDING, show 'processing', query the PSP by key/reference; webhook as a second signal; resolve inside the PSP's key window (Stripe 24 h, Adyen 7–14 d)".
- *Crash:* "The intent row survives; a sweeper resolves PENDING older than N seconds; without it the charge is an orphan found only by reconciliation".
- *Fulfilment:* "Ship only on a resolved SUCCEEDED; auth-then-capture at the pivot if supported (M17 ordering, not re-derived)".
Model answer: write-ahead intent row with a purchase-scoped key, PENDING on ambiguity, query-not-retry resolution by a sweeper within the key window, webhook as confirmation, fulfilment on resolved state only, and reconciliation as the backstop.

**D2: `wallet-ledger` (difficulty `core`), "Design the ledger for a wallet with transfers between users on different shards."** Prompt: "Users hold balances and send money to each other; wallets are sharded by user id; one large merchant receives 5% of all transfers. Design the ledger schema, how a cross-shard transfer works, and how you'd know if money was created or destroyed." Rubric:
- *Double-entry:* "Journal entries with lines summing to zero; append-only; balances derived or cached with a version" / mid: "a balance column per wallet" / red flag: "UPDATE balances in two shards and hope".
- *Cross-shard:* "Two local steps via an in-transit clearing account keyed by transfer id (saga from M17); or co-locate; 2PC only inside one database with a replicated coordinator".
- *Idempotency:* "transfer_id unique per leg; retries return the original entry".
- *Hot account:* "Merchant split into sub-accounts or batched postings (M09 ceiling referenced)".
- *Detection:* "Clearing accounts must return to zero; sum of all accounts constant; daily proof (Stripe-style clearing query)".
Model answer: double-entry journal, in-transit account for cross-shard transfers with idempotent legs, sub-accounts for the hot merchant, and continuous zero-balance checks on clearing accounts.

**D3: `recon-break` (difficulty `staff`), "Finance says we're $180k off this month."** Prompt: "The monthly close shows our captured total is $180k higher than the PSP's payouts on $60M volume (0.3%). The CFO asks whether to book it as fees. What do you do this week, and what do you change?" Rubric:
- *Don't plug:* "0.3% is a sum of offsetting errors; fees are known per transaction" / mid: "book it as fees/FX" / red flag: "adjust the balance to match".
- *Per-transaction match:* "Ledger ↔ PSP balance transactions ↔ bank payouts by id; categorise breaks".
- *Likely causes:* "Charged-but-failed, orphans, double posts, refunds/disputes not booked, fee/FX lines missing".
- *Customer impact first:* "Refund double charges before disputes; dispute fees exceed refunds".
- *Change the system:* "Daily/hourly reconciliation, explicit fee lines, aged-break alerts, a dollar-weighted completeness score, two-phase reviewed corrections (Stripe Ledger)".
Model answer: refuse the plug, run a per-transaction three-way match for the month, fix customer-facing breaks first, then make reconciliation daily with explicit fees and break ownership.

### 6.3 Quick-check MCQ (`kind: 'mcq'`, id `mastery-18-payments-ledger-payment-truths`, difficulty `warmup`)
**Prompt:** "Which statements are true?" Options:
- A new idempotency key per HTTP attempt prevents double charges when the user clicks "pay" again. (Wrong: the user's retry is a new attempt with a new key; the key must be scoped to the payment.)
- Stripe's v1 API returns the saved response, including a `500`, when a request is retried with the same idempotency key. **(correct)** Explanation: results are saved once endpoint execution begins *(verified)*.
- Stripe delivers webhook events in the order they were generated. (Wrong: no ordering guarantee; track event ids.)
- In a double-entry ledger every journal entry's lines sum to zero, so a non-zero clearing account signals a bug. **(correct)**
- Comparing monthly totals with the PSP detects double charges. (Wrong: offsetting errors cancel and small errors fall under the threshold.)
- A refund deletes the original charge entry. (Wrong: it is a new, compensating entry; the ledger is append-only.)

---

## 7. Verified Reading Room

URLs below were fetched in this session (Dec 2026). None is in the Continuity Ledger. The first five are the required readings; supplementary sources follow.

1. **Stripe. "Ledger: Stripe's system for tracking and validating money movement" (Ilya Ganelin, 16 Feb 2024).** https://stripe.dev/blog/ledger-stripe-system-for-tracking-and-validating-money-movement *(loaded; stripe.com/blog URL 301s here)*
   *Takeaway:* Stripe models every producer system as a state machine whose events move balances between accounts in an immutable double-entry log (~5 billion events/day), so a problem shows up as a **clearing account that should be zero but isn't**, plus timeliness and completeness checks against every producer id. It works because correctness is a query over the books rather than a hope about code paths: 99.99% of dollar volume is fully verified within four days, 99.999% of activity is triaged automatically, and corrections go through a two-phase reviewed process.
2. **Square. "Books, an immutable double-entry accounting database service" (Łukasz Strzałkowski, 16 Oct 2019).** https://developer.squareup.com/blog/books-an-immutable-double-entry-accounting-database-service/ *(loaded)*
   *Takeaway:* Square replaced a settlement ledger that struggled with split payouts and inconsistencies with books (balance + monotonic version), append-only journal entries and book entries that must sum to zero, on Spanner with UUIDs and interleaved tables to avoid hotspots. It worked because mistakes became new correcting entries with full traceability instead of edits, and a team of three ran ~20 TB by adding Spanner nodes.
3. **Uber. "How LedgerStore Supports Trillions of Indexes at Uber" (Kaushik Devarajaiah, 4 Apr 2024).** https://www.uber.com/us/en/blog/how-ledgerstore-supports-trillions-of-indexes/ *(loaded)*
   *Takeaway:* LedgerStore, Uber's immutable ledger store, offers strongly consistent indexes (intent written before the record, committed after, repaired on read) only where needed, e.g. card holds, eventually consistent indexes for history pages, and time-range indexes for cold-storage offload; moving off DynamoDB saved an estimated $6M+/year. It worked because they paid for strong consistency only where money decisions depend on it and proved migrations complete with order-independent checksums per time window; the earlier DynamoDB design failed when buffer tables weren't created in time and time-clustered writes hit hot partitions.
4. **Shopify. "10 Tips for Building Resilient Payment Systems" (Bart de Water, 28 Jul 2022).** https://shopify.engineering/building-resilient-payment-systems *(loaded)*
   *Takeaway:* Shopify's payments team pairs low timeouts (1 s open, 5 s read) and per-country circuit breakers with idempotency keys valid about 24 h (ULIDs cut INSERT time 50% versus UUIDv4) and continuous reconciliation that logs, auto-fixes and prevents mismatches with partners. It works because it treats every external call as possibly failed or ambiguous and makes the retry path safe instead of avoiding retries.
5. **Modern Treasury. "Accounting for Developers, Part I" (Lucas Rocha; updated 13 Aug 2025).** https://www.moderntreasury.com/journal/accounting-for-developers-part-i *(loaded)*
   *Takeaway:* Debit-normal vs credit-normal accounts, entries as directional flags, and the rule that every transaction records where money came from and where it went, so totals of debit-normal and credit-normal balances always match. It argues for immutable transactions with derived balances over a mutable balance column because that makes errors detectable and balances reconstructable at any date; the common failure is software that silently creates or destroys records of funds.

Supplementary (loaded unless noted): Stripe "Receive Stripe events in your webhook endpoint": https://docs.stripe.com/webhooks (3-day live retries, no ordering guarantee, duplicate events, return 2xx fast) · Stripe "Idempotent requests": https://docs.stripe.com/api/idempotent_requests (255 chars, 24 h pruning, saved 500s) · Stripe "Place a hold on a payment method": https://docs.stripe.com/payments/place-a-hold-on-a-payment-method (7-day card authorization windows) · Adyen "API idempotency": https://docs.adyen.com/development-resources/api-idempotency (7–14 days, 64 chars, code 704, `transient-error`) · TigerBeetle "Two-Phase Transfers": https://docs.tigerbeetle.com/coding/two-phase-transfers/ · Microsoft "Ledger overview" (Azure SQL / SQL Server): https://learn.microsoft.com/en-us/sql/relational-databases/security/ledger/ledger-overview · AWS Database Blog "Migrate an Amazon QLDB ledger to Amazon Aurora PostgreSQL": https://aws.amazon.com/blogs/database/migrate-an-amazon-qldb-ledger-to-amazon-aurora-postgresql/ (search summary only) · Uber "Migrating a Trillion Entries of Uber's Ledger Data from DynamoDB to LedgerStore" (11 Apr 2024): https://www.uber.com/blog/migrating-from-dynamodb-to-ledgerstore/ (search summary only).

Considered and not cited as required readings: Airbnb "Avoiding Double Payments in a Distributed Payments System" (Jon Chew, 2019; Medium returned 403, airbnb.tech mirror 404; known via search snippets only: Orpheus idempotency library, retryable vs non-retryable error classification, idempotency reads from the primary). Still free for later modules if a readable copy is found.

---

## 8. Builder notes and deliberate deviations

- Folder `src/chapters/mastery/18-payments-ledger/`, registry entry `id: 'mastery-18-payments-ledger'`, `book: 'mastery'`, `number: 18`, title `Design a Payment System & Ledger`. Tabs (storageKey `mastery-18-payments-ledger-tabs`): Core & Simulator · Cloud & AI Map · Design Doc Critique · Interview Drills · Real-World Blogs.
- Core & Simulator tab: the three-guarantee table from section 1 as a compact `<table>`, the three trade-offs as a short list, the wallet-transfer paragraph in `<Prose>`, then Payment Correctness Lab. Keep the brief under one screen.
- Copy the shape of `ddia/06-replication` (`Simulator.tsx` with presets + Advanced `<details>` with three sub-headings). The built-in qps slider is relabelled via `unit: 'payments/s'`.
- Deliberate deviation 1: steady-state expected counts per hour plus a single incident at t = 0; no time series. The "where the money went" chart replaces a timeline.
- Deliberate deviation 2: first-order model. One anomaly = one payment's amount; a double-charged customer counts once even if they retry twice; disputes, chargeback fees and refund costs are described in events, not computed.
- Deliberate deviation 3: the sweeper always succeeds within `QUERY_S` (inside the PSP key window). The key-window risk is taught in an event and in D1, not simulated.
- Deliberate deviation 4: PSPs use provider `oss` in the matrix (see 3). Wallet cross-shard transfers are brief + D2 only (M17 owns the protocol simulation).
- Matrix cells marked *(unverified)* must be verified or removed before shipping: all Braintree cells, Adyen notification semantics, pgAudit note, QLDB journal details, DynamoDB immutability, Azure Confidential Ledger cells, Spanner change streams, TigerBeetle id/`exists` behaviour and batch size (≈ 8,189, from memory). Constants `AMBIG`, `AMBIG_DOWN`, `USER_RETRY`, `K_EV`, `QUERY_S`, `PSP_LAT_S`, `REPLAY_REORDER`, `INTERNAL_DETECT_H`, `SETTLE_LAG_H` and all default rates are indicative.
- All ids and storage keys prefixed `mastery-18-payments-ledger-`.
