# Stage 0 findings — oracle and hypothesis

## Oracle
- Official `noid_tx` crate (v2.1.1, commit `6a483f5`) builds with rustc 1.100.1 from a
  sparse checkout of `ignotusnemo/parano1d` under `ref/parano1d`.
- `ref/parano1d/oracle` is a thin Rust wrapper with three commands:
  - `build` — construct openings from the six templates or a custom program
  - `decode` — decode a 699-byte opening, compute `code_id` + `o1…` root address
  - `run` — execute a call sequence through the real `check_call` / `integer_program::execute`
- The JS decoder (`src/core/opening.js`) reproduces every decoded field of the
  oracle's output on the openings tested (program, state, authorities, deadline,
  fee/reserve/payout caps, modes).

## Hypothesis validated
A custom contract advertised as "max 10 NOID per call" (`max_payout=10`,
`min_retained=100`, `max_fee=5`, balance 1000) with `claim_can_close` set lets
the claim side do a terminal close at height 500 and take 995 — far more than 10.

The real interpreter returns:
```
run(..., [{height:500, terminal:true, fee:5}]) -> ok, retained 995
```
So the close-branch inversion is real: a caller who trusted the "10 per call"
description loses the whole balance to a permitted close. This is the fineprint demo.

## Semantics confirmed from source
- Balance equation: `input_sum == output_sum + fee`.
- Continuing call: output 0 = successor (owner = `successor(next).root()`, amount = retained),
  optional output 1 = payout (amount <= max_payout; owner must equal `recipient_at(height)`
  unless ANY_PAYOUT_RECIPIENT is set).
- Terminal (close) call: output 0 = `recipient_at(height)`, no output 1, no successor.
  The retained/`payout` context values invert relative to a continuing call: on a
  close, `retained` is the whole remaining balance and `payout` is 0.
- `height < deadline` selects the claim branch; `height >= deadline` selects recovery.
- Mode bits independently permit continue/close per branch.
