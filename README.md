# Fineprint

Know what a Parano1d contract can do to you **before** you fund or accept it.

Fineprint takes only a Parano1d contract's 699-byte public opening — no source,
no declared postconditions — and tells a recipient / payer / funder what the
contract can actually do to them, scoped to their role. It reasons about
**emergent behaviour across chained permitted calls** (e.g. continue → continue
→ close, or the recovery-vs-claim branch), not just single-call validation.

## What it answers

For a chosen role, every verdict is role-specific and question-specific. There is
never a single "safe" badge. Each verdict is one of:

- **Broken** — a concrete counterexample call sequence exists, **replayed against
  the official interpreter before it is shown**. The trace is included.
- **Proven** — no violating call exists in the modelled scope.
- **Unknown** — solver timeout, or bounded induction that could not be closed
  (reported as "no violation found within N calls", never as Proven).

Every verdict carries its modelling assumptions next to it, and a conclusion that
can depend on unbounded depth is reported as bounded, not proven.

## Trust boundary — no LLM decides a verdict

- The **decoder**, **semantic model**, and **property engine** are deterministic.
- The **plain-English rules** are derived mechanically from the decoded opening.
- The **counterexamples** are replayed through the real `noid_tx` interpreter
  (`ref/parano1d/oracle`) before they are labelled Broken.
- A solver timeout is surfaced as Unknown, never guessed.

## Architecture

```
src/core/opening.js     decode/encode the 699-byte ABI-3 opening (no deps)
src/core/commitment.js  identity check: recompute the o1… address via official
                        Poseidon2b compiled to WASM (wasmcommit.wasm)
src/core/model.js       encode one call as exact Z3 constraints (matches
                        check_call + integer_program::execute)
src/core/properties.js  the verdict questions, chained induction, trace extraction
src/core/verdicts.js    role-scoped orchestration + oracle replay confirmation
src/core/explain.js     deterministic plain-English rules + template matcher
src/core/replay.js      replay a counterexample against the official interpreter
src/app/main.js         browser UI
bin/fineprint.mjs       CLI: fineprint check <file|hex> --role payer|payee
server.mjs              thin backend (serves the app + /api/analyze)
ref/parano1d/           sparse checkout of the official repo + oracle + wasmcommit
```

Rust (WASM + oracle) is used **only** for the two things we refuse to
hand-roll: the Poseidon2b commitment and the reference interpreter. The solver
runs on Node in the thin backend because Z3's WASM build needs pthread workers
that browsers cannot reliably create; decoding, identity, and explanation stay
client-side.

## Reproduce the oracle (Stage 0 hard-stop)

```bash
cd ref/parano1d
export PATH="$HOME/.cargo/bin:$PATH"
cargo build -p oracle          # reference interpreter
cargo build -p wasmcommit --target wasm32-unknown-unknown --release
```

The oracle is a thin Rust wrapper over the official `noid_tx` crate:

- `{"cmd":"build", ...}` — construct openings from the six official templates or
  a custom program.
- `{"cmd":"decode","opening_hex":"…"}` — decode + compute `code_id` / `o1…` root.
- `{"cmd":"run","opening_hex":"…","input_amount":N,"calls":[…]}` — execute a call
  sequence through the real `check_call` / `integer_program::execute`.

## Verify correctness

```bash
npm install
npm test                       # decoder, identity, template, replay, pinned-model tests
npm run test:differential      # N random programs x calls: Z3 model vs real interpreter
npm run test:templates         # all six official templates, hand-checked expectations
```

The differential test pins every symbolic choice to the exact call the oracle
received and asserts the Z3 model's validity decision matches the interpreter.
Current status: **1600/1600 agreement, 0 disagreements** (single-call scope).

## Use

CLI:

```bash
node bin/fineprint.mjs check contract.json --role payee --balance 1000
node bin/fineprint.mjs check <opening-hex> --role payer --balance 1000 --json
```

Exits non-zero if any verdict for the selected role is Broken.

Web:

```bash
npm run build && npm run serve     # http://localhost:5175
```

Paste an opening hex or an ObjectInfo JSON, pick a role, and read the verdicts.
The address in the file is checked against one recomputed from the opening — a
mismatch (a doctored or stale file) stops analysis.

## Demo: the "limit of 10 per call" flaw

A contract advertised as "max 10 micronoid per call" (max_payout 10,
min_retained 100, max_fee 5, balance 1000) that also sets `claim_can_close`
lets the claim side **close** and take the entire remaining balance — 1000, not
10 — because a close is not capped by `max_payout`. Fineprint reports it as
Broken, with a trace that the official interpreter confirms extracts 1000:

```
[BROKEN] Can the recovery side take more than 10 micronoid in one call?
    ✓ replayed against the official interpreter — extracted 1000
[BROKEN] Can the recovery side close the contract and take the whole remaining balance?
```

This hypothesis was validated in Stage 0 against the real interpreter before any
product work, as the plan required.

## Honest limits

- Single-call verdicts are exact against the interpreter (differentially tested).
- Multi-call checks are **bounded** (default depth 3); "no violation found within
  N calls" is not a proof for all N.
- The fee-drain question is currently bounded-only and reported as Unknown.
- Counterexamples depend on the assumption that the modelled party can submit any
  call the policy permits at any height it chooses.
- Z3 runs server-side in the demo; the model itself is pure JS and ported to
  anything with a Z3 binding.
