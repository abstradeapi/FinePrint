// Stage 2 check: analyze all six official templates and assert hand-derived
// expected verdicts. Uses the real oracle to build openings and replay traces.
import { loadZ3 } from '../src/core/z3.js';
import { decodeOpening } from '../src/core/opening.js';
import { runVerdicts } from '../src/core/verdicts.js';
import { oracleBuild, addrHex } from '../oracle.mjs';

const z3 = await loadZ3(5000);

const fixtures = [
  {
    name: 'refundable_payment',
    build: () => oracleBuild({ template: 'refundable_payment', payer: addrHex(1), payee: addrHex(2), expiry_height: 500, max_fee: 10 }),
    // By design: payee closes before expiry, payer recovers after. No continuing calls.
    role: 'claim',
    balance: 1000n,
    expect: { close_take_all: 'broken' }, // the claim side (payee) can take all by close — by design
  },
  {
    name: 'timelocked_vault',
    build: () => oracleBuild({ template: 'timelocked_vault', owner: addrHex(1), unlock_height: 1000, max_fee: 10 }),
    role: 'claim',
    balance: 1000n,
    // Before the deadline nothing is permitted; after, owner recovers. The "other side"
    // (recovery) can close — but that is the owner, and taking all is by design.
    expect: { close_take_all: 'broken' },
  },
  {
    name: 'allowance_wallet',
    build: () => oracleBuild({ template: 'allowance_wallet', spending_key: addrHex(1), recovery_key: addrHex(2), payout_recipient: addrHex(3), recover_at: 1000, max_fee: 5, max_payout: 10, min_retained: 100 }),
    role: 'recovery', // payer/recovery side: question is about the claim (spending) side
    balance: 1000n,
    // Spending key can continue paying max 10/call; cannot close. So "take more than 10 in
    // one call" (other=claim) should be PROVEN under max_payout enforcement.
    expect: { single_call_take: 'proven', close_take_all: 'proven', reserve_breach: 'proven' },
  },
  {
    name: 'period_budget_wallet',
    build: () => oracleBuild({ template: 'period_budget_wallet', spending_key: addrHex(1), recovery_key: addrHex(2), payout_recipient: addrHex(3), start_height: 100, period_blocks: 1000, budget: 500, recover_at: 5000, max_fee: 5, max_payout: 100, min_retained: 100 }),
    role: 'recovery',
    balance: 1000n,
    expect: { single_call_take: 'proven' },
  },
  {
    name: 'recurring_payment',
    build: () => oracleBuild({ template: 'recurring_payment', payer: addrHex(1), payee: addrHex(2), first_due_height: 100, period_blocks: 1000, payment: 100, recover_at: 5000, max_fee: 5 }),
    role: 'recovery',
    balance: 1000n,
    // Claim side may only pay exactly `payment` per continuing call; max_payout is set
    // to payment, so a single call cannot exceed it.
    expect: { single_call_take: 'proven', close_take_all: 'proven' },
  },
  {
    name: 'tranche_vesting',
    build: () => oracleBuild({ template: 'tranche_vesting', beneficiary: addrHex(1), first_unlock_height: 100, period_blocks: 1000, tranche_amount: 100, mature_at: 5000, max_fee: 5 }),
    role: 'recovery',
    balance: 1000n,
    expect: { single_call_take: 'proven' },
  },
];

let failures = 0;
for (const fx of fixtures) {
  const built = fx.build();
  if (built.error) { console.log(`SKIP ${fx.name}: ${built.error}`); continue; }
  const opening = decodeOpening(built.opening_hex);
  const verdicts = await runVerdicts(opening, fx.role, fx.balance, { openingHex: built.opening_hex });
  const byId = Object.fromEntries(verdicts.map((v) => [v.id, v.verdict]));
  let ok = true;
  for (const [id, want] of Object.entries(fx.expect)) {
    if (byId[id] !== want) { ok = false; console.log(`  MISMATCH ${fx.name}.${id}: got ${byId[id]}, want ${want}`); failures++; }
  }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${fx.name}: ${JSON.stringify(byId)}`);
}
console.log(failures === 0 ? '\nAll template expectations met.' : `\n${failures} expectation(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
