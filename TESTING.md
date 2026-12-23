# Fineprint — Testing Walkthrough

This is a plain-language record of how we tested Fineprint and what actually
happened, including the failures we found and fixed. Every number below came
from running the commands on a fresh clone of the pushed repo.

---

## 1. What we are testing, and why it matters

Fineprint reads a Parano1d contract's 699-byte public opening and tells a
payer/payee what the contract can actually do to them. The whole product
depends on one claim:

> Our analysis matches what the real Parano1d interpreter would do.

If our model is wrong, we produce a wrong verdict — and a wrong "safe" or
"broken" is worse than no tool at all. So the most important test is:

**Does our model agree with the official interpreter on the same call?**

We built a small Rust "oracle" that wraps the official `noid_tx` crate and runs
real calls. Then we compared our Z3 model against it, over and over, on random
contracts.

---

## 2. Step-by-step: what we ran

### Step 1 — Get a fresh copy

```bash
git clone https://github.com/abstradeapi/FinePrint.git fp-verify
cd fp-verify
```

This gives only the source. There is no prebuilt oracle, no `node_modules`, no
build output — so nothing is hidden.

### Step 2 — Rebuild the official interpreter + WASM

```bash
bash tools/setup-oracle.sh
```

What happened: the script cloned the official `parano1d` repo, trimmed it to the
crates we need, and built two things:

- `ref/parano1d/target/debug/oracle` — the reference interpreter (22 MB)
- `src/core/assets/wasmcommit.wasm` — the official Poseidon2b hash as WASM (56 KB)

Both built successfully.

### Step 3 — Install dependencies

```bash
npm install
```

Result: `found 0 vulnerabilities`.

### Step 4 — Run the unit tests

```bash
npm test
```

Real output (fresh clone):

```
✔ decode matches oracle fields and round-trips
✔ identity check recomputes the o1 address matching the oracle
✔ template matcher recognises refundable_payment
✔ decoder rejects bad magic, version, and instructions
✔ close-take-all is found and replayed against the official interpreter
✔ model validity agrees with the oracle on a pinned call
ℹ tests 6   pass 6   fail 0
```

### Step 5 — Run the six official templates

```bash
npm run test:templates
```

Real output:

```
PASS refundable_payment:     {"close_take_all":"broken", ...}
PASS timelocked_vault:       {"close_take_all":"broken", ...}
PASS allowance_wallet:       {"single_call_take":"proven","close_take_all":"proven", ...}
PASS period_budget_wallet:   {"single_call_take":"proven","close_take_all":"proven", ...}
PASS recurring_payment:      {"single_call_take":"proven","close_take_all":"proven", ...}
PASS tranche_vesting:        {"single_call_take":"proven","close_take_all":"proven", ...}
All template expectations met.
```

Each expectation was worked out by hand from the contract's policy before we ran
the solver, then compared.

### Step 6 — The big one: differential testing

```bash
npm run test:differential
```

This generates random contract programs and random calls, sends each call to the
**real interpreter** and to **our Z3 model**, and checks they give the same
answer (valid / rejected).

Real output, fresh clone:

```
checked 400, agree 400, disagree 0
```

We also ran a larger pass earlier: **1600 checked, 1600 agree, 0 disagree**.

### Step 7 — The CLI

```bash
node bin/fineprint.mjs check evil.json --role payee --balance 1000
```

It prints two BROKEN verdicts and exits with code **1** (non-zero on Broken, so
it can gate CI).

### Step 8 — The web app

```bash
npm run build && npm run serve
# open http://localhost:5175
```

We pasted the opening, picked "Payee / claim side", and clicked Analyze. The page
showed the BROKEN verdicts with the line:

> ✓ counterexample replayed against the official interpreter — extracted 1000 micronoid

---

## 3. The demo, checked by the real interpreter

A contract advertised as "max 10 micronoid per call" (max_payout 10,
min_retained 100, max_fee 5, balance 1000) but which also allows the claim side to
**close** the contract. A close is not capped by the per-call payout limit.

The official interpreter confirms: the claim side can close at the deadline and
take **1000 of 1000**, not 10.

Fineprint reports:

```
[BROKEN] Can the recovery side take more than 10 micronoid in one call?
    ✓ replayed against the official interpreter — extracted 1000
[BROKEN] Can the recovery side close the contract and take the whole remaining balance?
```

The key rule is: **we never show a BROKEN verdict until the official interpreter
has replayed the counterexample and agreed.** If replay fails, the verdict is
downgraded to UNKNOWN, never shown as confirmed.

---

## 4. Bugs the differential test caught (honest list)

Differential testing was not decoration — it caught real mistakes in our model.
First run: the model and interpreter disagreed on **24 of 480** calls. Three real
bugs:

1. **Payout owner not zeroed when there is no payout.** When a call has only one
   output, the interpreter reads the second output's owner as the zero dummy
   address. Our model left it free. Fixed.
2. **Dummy payout slot.** With no second output, the `payout_slot` operand reads
   `0`. Our model left it free. Fixed.
3. **Slot overlap.** The validator rejects a call where an input slot equals an
   output slot. Our model didn't forbid it. Fixed.

After the fixes, we re-ran until agreement was **100%** (1600/1600 and 400/400 on
the fresh clone). No disagreements remain in the single-call scope.

Some early "disagreements" were bugs in the *test harness*, not the model (e.g.
not pinning the exact call values). We note that because being honest about what
was a model bug vs. a harness bug is part of the testing.

---

## 5. What is NOT tested / limits

To be clear about scope:

- **Single-call verdicts** are exact against the interpreter (differentially
  tested, 0 disagreements).
- **Multi-call checks** are bounded (default depth 3). "No violation found within
  3 calls" is reported as UNKNOWN, never as PROVEN.
- **Fee-drain** is bounded-only and reported as UNKNOWN.
- An unclosed induction is never called PROVEN.
- The solver runs in a thin Node backend because Z3's browser WASM build needs
  pthread workers browsers don't reliably provide. Decoding, the identity check,
  and the plain-English rules all run client-side.
- No LLM decides any verdict. All verdicts come from the deterministic Z3 model,
  and all BROKEN verdicts are replayed against the **real** interpreter.

---

## 6. How a judge can reproduce all of this in ~5 minutes

```bash
git clone https://github.com/abstradeapi/FinePrint.git fp-verify
cd fp-verify
bash tools/setup-oracle.sh    # ~1–2 min (clones official repo + builds Rust)
npm install
npm test                       # 6/6 pass
npm run test:templates         # all 6 templates pass
npm run test:differential      # 400/400 agree, 0 disagree
npm run build && npm run serve # http://localhost:5175
```

Everything above runs locally. No wallet, no secrets, no funds touched.
