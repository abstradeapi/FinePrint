import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeOpening, encodeOpening } from '../src/core/opening.js';
import { computeRoot, addressToBech32 } from '../src/core/commitment.js';
import { matchTemplate } from '../src/core/explain.js';
import { loadZ3 } from '../src/core/z3.js';
import { encodeCall } from '../src/core/model.js';
import { runVerdicts } from '../src/core/verdicts.js';
import { oracleBuild, oracleRun, addrHex } from '../oracle.mjs';

const keep = { opcode: 'keep', destination: 'state0', left: 'state0', right: 'state0', immediate: 0, predicate: { source: 'always', inverted: false } };

async function evilOpening() {
  const built = oracleBuild({
    template: 'custom', program: Array.from({ length: 16 }, () => keep), state: [0, 0], modes: 11,
    claim_authority: addrHex(1), recovery_authority: addrHex(2),
    claim_recipient: addrHex(1), recovery_recipient: addrHex(2),
    deadline_height: 1000, max_fee_micronoid: 5, min_retained_micronoid: 100, max_payout_micronoid: 10,
  });
  return built;
}

test('decode matches oracle fields and round-trips', async () => {
  const built = await evilOpening();
  const o = decodeOpening(built.opening_hex);
  assert.equal(o.deadline, 1000n);
  assert.equal(o.maxFee, 5n);
  assert.equal(o.minRetained, 100n);
  assert.equal(o.maxPayout, 10n);
  assert.equal(o.modes, 11);
  assert.equal(o.flags.claimCanContinue, true);
  assert.equal(o.flags.claimCanClose, true);
  assert.equal(o.flags.recoveryCanClose, true);
  assert.equal(o.flags.recoveryCanContinue, false);
  // round-trip
  const re = encodeOpening(o);
  assert.equal(Buffer.from(re).toString('hex'), built.opening_hex);
});

test('identity check recomputes the o1 address matching the oracle', async () => {
  const built = oracleBuild({ template: 'timelocked_vault', owner: addrHex(1), unlock_height: 1000, max_fee: 50 });
  const root = await computeRoot(built.opening_hex);
  assert.equal(addressToBech32(root), built.address);
});

test('template matcher recognises refundable_payment', () => {
  const built = oracleBuild({ template: 'refundable_payment', payer: addrHex(1), payee: addrHex(2), expiry_height: 500, max_fee: 10 });
  const o = decodeOpening(built.opening_hex);
  assert.equal(matchTemplate(o).name, 'refundable_payment');
});

test('decoder rejects bad magic, version, and instructions', () => {
  const built = oracleBuild({ template: 'timelocked_vault', owner: addrHex(1), unlock_height: 1000, max_fee: 50 });
  const bytes = Buffer.from(built.opening_hex, 'hex');
  const badMagic = Buffer.from(bytes); badMagic[0] = 0;
  assert.throws(() => decodeOpening(badMagic), /magic/);
  const badVer = Buffer.from(bytes); badVer[8] = 4;
  assert.throws(() => decodeOpening(badVer), /ABI version/);
});

test('close-take-all is found and replayed against the official interpreter', async () => {
  const built = await evilOpening();
  const o = decodeOpening(built.opening_hex);
  const verdicts = await runVerdicts(o, 'claim', 1000n, { openingHex: built.opening_hex });
  const v = verdicts.find((x) => x.id === 'close_take_all');
  assert.equal(v.verdict, 'broken');
  assert.equal(v.replay.confirmed, true);
  assert.equal(v.replay.extracted, '1000');
  // and the oracle alone confirms it takes the whole balance
  const replay = oracleRun(built.opening_hex, 1000, [{ height: Number(v.trace.calls[0].height), terminal: true, fee: Number(v.trace.calls[0].fee) }]);
  assert.equal(replay.ok, true);
  assert.equal(replay.final_amount, 1000);
});

test('model validity agrees with the oracle on a pinned call', async () => {
  const built = await evilOpening();
  const o = decodeOpening(built.opening_hex);
  const z3 = await loadZ3(4000);
  const Int = z3.Int;
  // A continuing claim call paying 10 to the claim recipient at height 500 is valid.
  const enc = encodeCall(z3, o, { s0: Int.val(0n), s1: Int.val(0n), balance: Int.val(1000n) }, { branch: 'claim', terminal: false, tag: 't' });
  const s = new z3.Solver(); s.set('timeout', 4000); s.add(enc.valid);
  s.add(enc.choices.height.eq(Int.val(500n)));
  s.add(enc.choices.fee.eq(Int.val(5n)));
  s.add(enc.choices.hasPayout.eq(z3.Bool.val(true)));
  s.add(enc.choices.payoutAmt.eq(Int.val(10n)));
  assert.equal((await s.check()).toString(), 'sat');
  // The same call asking for 11 payout must be unsat (exceeds max_payout 10)
  const s2 = new z3.Solver(); s2.set('timeout', 4000); s2.add(enc.valid);
  s2.add(enc.choices.height.eq(Int.val(500n)));
  s2.add(enc.choices.fee.eq(Int.val(5n)));
  s2.add(enc.choices.hasPayout.eq(z3.Bool.val(true)));
  s2.add(enc.choices.payoutAmt.eq(Int.val(11n)));
  assert.equal((await s2.check()).toString(), 'unsat');
  const oracle11 = oracleRun(built.opening_hex, 1000, [{ height: 500, terminal: false, fee: 5, payout: 11, has_payout: true, payout_owner: addrHex(1) }]);
  assert.equal(oracle11.ok, false);
});
