<div align="center">
  <img src="./docs/banner.svg" alt="FinePrint Banner" width="100%" />
  <h1>FinePrint</h1>
  <p><strong>Know what a Parano1d contract can do to you <em>before</em> you fund or accept it.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/Target-Parano1d%20ABI--3-EA580C?style=flat-square" alt="Parano1d ABI-3" />
    <img src="https://img.shields.io/badge/Solver-Z3%20SMT-F97316?style=flat-square" alt="Z3 SMT" />
    <img src="https://img.shields.io/badge/Oracle%20%26%20WASM-Rust-FB923C?style=flat-square&logo=rust&logoColor=white" alt="Rust WASM & Oracle" />
    <img src="https://img.shields.io/badge/Runtime-Node.js-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js" />
    <img src="https://img.shields.io/badge/Build-Vite-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
    <img src="https://img.shields.io/badge/Differential%20Tests-1600%2F1600-15803D?style=flat-square" alt="1600/1600 agreement" />
    <img src="https://img.shields.io/badge/License-MIT-7C5642?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="#what-it-answers">What It Answers</a> •
    <a href="#trust-boundary">Trust Boundary</a> •
    <a href="#architecture">Architecture</a> •
    <a href="#verify-correctness">Verification</a> •
    <a href="#demo-the-limit-of-10-per-call-flaw">Demo</a> •
    <a href="#usage">Usage</a>
  </p>
</div>

FinePrint takes only a Parano1d contract's **699-byte public opening** — no source, no declared postconditions — and tells a recipient, payer, or funder what the contract can actually do to them, scoped to their role. It reasons about **emergent behaviour across chained permitted calls** (e.g. `continue → continue → close`, or the recovery-vs-claim branch), not just single-call validation.

---

## What It Answers

For a chosen role, every verdict is role-specific and question-specific. There is never a single `"safe"` badge.

| Verdict | Meaning | Proof / Evidence |
| :--- | :--- | :--- |
| **Broken** | A concrete counterexample call sequence exists | Replayed against the official `noid_tx` interpreter before display; trace included |
| **Proven** | No violating call exists in the modelled scope | Exact within the stated model and assumptions |
| **Unknown** | Solver timeout or unclosed bounded induction | Reported as *"no violation found within N calls"*, never as Proven |

Every verdict carries its modelling assumptions next to it, and any conclusion that can depend on unbounded depth is reported as bounded, not proven.

---

## Trust Boundary

> **No LLM decides a verdict.**

![FinePrint Deterministic Verification Pipeline](./docs/trust-pipeline.svg)

- The **decoder**, **semantic model**, and **property engine** are deterministic.
- The **plain-English rules** are derived mechanically from the decoded opening.
- **Identity verification** recomputes the `o1…` address via official Poseidon2b compiled to WASM; a mismatch (doctored or stale file) halts analysis immediately.
- **Counterexamples** are replayed through the real `noid_tx` interpreter (`ref/parano1d/oracle`) before being labelled **Broken**.
- A solver timeout is surfaced as **Unknown**, never guessed.

---

## Architecture

```mermaid
flowchart LR
    U["User (Browser / CLI)"] --> FE["Browser UI (src/app/main.js)"]
    U --> CLI["CLI (bin/fineprint.mjs)"]
    FE --> ID["Identity Check (Poseidon2b WASM)"]
    FE -->|"HTTP /api/analyze"| API["Node Backend (server.mjs)"]
    CLI --> DEC["Opening Decoder (src/core/opening.js)"]
    API --> DEC
    DEC --> MOD["Z3 Model & Properties (model.js / properties.js)"]
    MOD --> ORC["Official Oracle (ref/parano1d/oracle · noid_tx)"]
    ORC --> OUT["Role Verdicts & Rules (verdicts.js / explain.js)"]
```

### Core Request & Verification Flow

```mermaid
sequenceDiagram
    actor User
    participant Client as "Client (UI / CLI)"
    participant WASM as "Poseidon2b WASM"
    participant Solver as "Node + Z3 Solver"
    participant Oracle as "noid_tx Oracle"

    User->>Client: Provide 699-byte opening hex or ObjectInfo JSON + role
    Client->>WASM: Recompute o1… address
    WASM-->>Client: Verified identity (or halt on mismatch)
    Client->>Solver: Decode ABI-3 opening & encode Z3 constraints
    Solver->>Solver: Evaluate single-call & bounded (k=3) properties
    alt Counterexample found
        Solver->>Oracle: Replay call sequence (cmd: "run")
        Oracle-->>Solver: Execution result & extracted amount
        Solver-->>Client: BROKEN + verified trace + plain-English rule
    else No violation in scope
        Solver-->>Client: PROVEN (exact) or UNKNOWN (bounded / timeout)
    end
```

### Tech Stack & Component Breakdown

| Layer | Technology | Responsibility |
| :--- | :--- | :--- |
| **Opening Decoder** | JavaScript (`src/core/opening.js`) | Decode/encode the 699-byte ABI-3 opening (zero dependencies) |
| **Identity Check** | Rust → WASM (`wasmcommit.wasm`) | Official Poseidon2b commitment recomputation (`o1…` address) |
| **Semantic Model** | JavaScript + Z3 (`src/core/model.js`) | Exact Z3 constraints matching `check_call` + `integer_program::execute` |
| **Property Engine** | JavaScript (`src/core/properties.js`) | Verdict questions, chained induction, trace extraction |
| **Oracle Replay** | Rust (`ref/parano1d/oracle`) | Reference `noid_tx` interpreter confirming every **Broken** verdict |
| **Explainer & Orchestration** | JavaScript (`verdicts.js`, `explain.js`, `replay.js`) | Role-scoped verdicts, mechanical plain-English rules, template matcher |
| **Web UI & Thin Backend** | Vite + Node.js (`src/app/main.js`, `server.mjs`) | Serves browser UI + `/api/analyze` (Z3 runs in Node for pthread reliability) |
| **CLI** | Node.js (`bin/fineprint.mjs`) | `fineprint check <file\|hex> --role payer\|payee` |

Rust (WASM + oracle) is used **only** for the two components we refuse to hand-roll: the Poseidon2b commitment and the reference interpreter. Decoding, identity, and explanation stay client-side.

---

## Repository Layout

```text
FinePrint/
├── bin/                      # CLI entry point (fineprint.mjs)
├── src/
│   ├── core/
│   │   ├── opening.js        # Zero-dep 699-byte ABI-3 decoder/encoder
│   │   ├── commitment.js     # Poseidon2b WASM identity verification (o1…)
│   │   ├── model.js          # Exact single-call Z3 constraints
│   │   ├── properties.js     # Verdict questions, chained induction, traces
│   │   ├── verdicts.js       # Role-scoped orchestration + oracle confirmation
│   │   ├── explain.js        # Deterministic plain-English rules & templates
│   │   └── replay.js         # Replay counterexamples against official oracle
│   └── app/
│       └── main.js           # Browser UI
├── test/                     # Unit, template, replay, and differential tests
├── tools/                    # Supporting scripts and utilities
├── docs/                     # Standalone SVG banners and visual diagrams
├── oracle.mjs                # Node wrapper for the official Rust oracle
├── server.mjs                # Thin backend serving the web app + /api/analyze
├── index.html                # Vite web entry HTML
├── vite.config.js            # Vite build configuration
├── package.json              # Node scripts and dependencies
├── STAGE0_FINDINGS.md        # Stage 0 hard-stop validation notes
├── TESTING.md                # Test methodology and verification logs
├── LICENSE                   # MIT License
└── README.md                 # Project documentation
```

> **Note:** `ref/parano1d/` holds the sparse checkout of the official Parano1d repository, `oracle`, and `wasmcommit` (built locally per the reproduction steps below).

---

## Demo: The `"limit of 10 per call"` Flaw

A contract advertised as *"max 10 micronoid per call"* (`max_payout 10`, `min_retained 100`, `max_fee 5`, `balance 1000`) that also sets `claim_can_close` lets the claim side **close** and take the entire remaining balance — **1000**, not **10** — because a close is not capped by `max_payout`.

![Stage 0 Validated Flaw — Limit of 10 per call vs claim_can_close](./docs/limit-of-10-exploit.svg)

<details>
<summary><strong>Sample Output (Stage 0 Validated)</strong></summary>

```text
[BROKEN] Can the recovery side take more than 10 micronoid in one call?
 ✓ replayed against the official interpreter — extracted 1000
[BROKEN] Can the recovery side close the contract and take the whole remaining balance?
```

This hypothesis was validated in **Stage 0** against the real `noid_tx` interpreter before any product work began. See [`STAGE0_FINDINGS.md`](./STAGE0_FINDINGS.md) for full details.

</details>

---

## Verify Correctness

![Differential Testing Summary — 1600/1600 agreement](./docs/differential-testing.svg)

```bash
npm install
npm test                    # decoder, identity, template, replay, pinned-model tests
npm run test:differential   # N random programs × calls: Z3 model vs real interpreter
npm run test:templates      # all six official templates, hand-checked expectations
```

| Command | Scope | Current Verified Result |
| :--- | :--- | :--- |
| `npm test` | Decoder, identity, template, replay, pinned-model | Core suite |
| `npm run test:differential` | Random programs × calls: Z3 model vs `noid_tx` | **1600/1600 agreement, 0 disagreements** (single-call scope) |
| `npm run test:templates` | All 6 official Parano1d templates | Hand-checked expectations |

See [`TESTING.md`](./TESTING.md) for detailed testing logs and methodology.

---

## Reproduce the Oracle (Stage 0 Hard-Stop)

```bash
bash tools/setup-oracle.sh
```

Or by hand:

```bash
cd ref/parano1d
export PATH="$HOME/.cargo/bin:$PATH"
cargo build -p oracle                                         # reference interpreter
cargo build -p wasmcommit --target wasm32-unknown-unknown --release
```

| Oracle Command | Purpose |
| :--- | :--- |
| `{"cmd":"build", ...}` | Construct openings from the six official templates or a custom program |
| `{"cmd":"decode","opening_hex":"…"}` | Decode opening and compute `code_id` / `o1…` root |
| `{"cmd":"run","opening_hex":"…","input_amount":N,"calls":[…]}` | Execute a call sequence through the real `check_call` / `integer_program::execute` |

---

## Usage

### CLI

```bash
node bin/fineprint.mjs check contract.json --role payee --balance 1000
node bin/fineprint.mjs check <opening-hex> --role payer --balance 1000 --json
```

Exits **non-zero** if any verdict for the selected role is **Broken**.

### Web Interface

```bash
npm run build && npm run serve   # http://localhost:5175
```

Paste an opening hex or an `ObjectInfo` JSON, pick a role, and inspect the verdicts. The address in the file is checked against the one recomputed from the opening — a mismatch stops analysis.

---

## Honest Limits

- Single-call verdicts are exact against the official interpreter (differentially tested: **1600/1600**).
- Multi-call checks are **bounded** (default depth `3`); *"no violation found within N calls"* is not a proof for all `N`.
- The fee-drain question is currently bounded-only and reported as **Unknown**.
- Counterexamples assume the modelled party can submit any call the policy permits at any height it chooses.
- Z3 runs server-side in the demo; the model itself is pure JS and portable to anything with a Z3 binding.

---

## License

Released under the [MIT License](./LICENSE).
