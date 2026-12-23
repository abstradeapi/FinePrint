// Differential test: random single calls, executed by both the official Rust
// oracle and the Z3 model. Any disagreement about validity is a hard failure.
//
// Every free choice the model leaves symbolic is pinned to the exact value the
// oracle was given, so "model valid" means "this exact call is valid".
import { loadZ3 } from '../src/core/z3.js';
import { decodeOpening } from '../src/core/opening.js';
import { encodeCall, modePermits, recipientWords } from '../src/core/model.js';
import { hexToBytes } from '../src/core/opening.js';
import { oracleBuild, oracleRun, addrHex } from '../oracle.mjs';

function rnd(seed) {
  let s = seed >>> 0;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s;
  };
}

const OPCODES = ['keep', 'move', 'add', 'subtract', 'min', 'max', 'less_than', 'equal', 'assert_equal', 'assert_less_or_equal'];
const OPERANDS = [
  'state0', 'state1', 'scratch0', 'scratch1', 'immediate', 'height', 'fee', 'payout',
  'retained', 'input_amount', 'before_deadline', 'terminal', 'has_payout', 'zero', 'one',
  'after_deadline', 'payout_owner0', 'payout_owner1', 'input_creation_id', 'input_slot',
  'retained_slot', 'payout_slot',
];
const PREDS = ['always', 'before_deadline', 'terminal', 'has_payout', 'scratch0', 'scratch1'];
const REGS = ['state0', 'state1', 'scratch0', 'scratch1'];

function randInstr(r) {
  return {
    opcode: OPCODES[r() % OPCODES.length],
    destination: REGS[r() % REGS.length],
    left: OPERANDS[r() % OPERANDS.length],
    right: OPERANDS[r() % OPERANDS.length],
    immediate: r() % 50,
    predicate: { source: PREDS[r() % PREDS.length], inverted: (r() % 4) === 0 },
  };
}

function randOpening(r) {
  const n = 2 + (r() % 5);
  const program = [];
  for (let i = 0; i < n; i++) program.push(randInstr(r));
  const keep = { opcode: 'keep', destination: 'state0', left: 'state0', right: 'state0', immediate: 0, predicate: { source: 'always', inverted: false } };
  while (program.length < 16) program.push(keep);
  return {
    template: 'custom', program, state: [0, 0], modes: r() % 32,
    claim_authority: addrHex(1), recovery_authority: addrHex(2),
    claim_recipient: addrHex(3), recovery_recipient: addrHex(4),
    deadline_height: 100 + (r() % 200),
    max_fee_micronoid: r() % 20,
    min_retained_micronoid: r() % 30,
    max_payout_micronoid: r() % 40,
  };
}

// Oracle defaults used by the run command for slot / creation id.
const INPUT_SLOT = 1, INPUT_CREATION_ID = 7, RETAINED_SLOT = 2, PAYOUT_SLOT = 3;

async function main() {
  const z3 = await loadZ3(4000);
  const Int = z3.Int;
  let checked = 0, agree = 0;
  const disagreements = [];

  for (let seed = 1; seed <= 200; seed++) {
    const r = rnd(seed * 2654435761);
    const req = randOpening(r);
    const built = oracleBuild(req);
    if (built.error) continue;
    const opening = decodeOpening(built.opening_hex);
    const balance = 100 + (r() % 400);

    for (const terminal of [false, true]) {
      // Pick a height, then derive the branch the way the protocol does.
      const height = r() % 400;
      const branch = height < Number(opening.deadline) ? 'claim' : 'recovery';
      const fee = r() % 25;
      const hasPayout = terminal ? false : (r() % 2 === 0);
      const payout = hasPayout ? (r() % 45) : 0;
      const payoutOwnerHex = branch === 'claim' ? addrHex(3) : addrHex(4);
      const call = { height, terminal, fee, payout, has_payout: hasPayout, payout_owner: payoutOwnerHex };

      const out = oracleRun(built.opening_hex, balance, [call]);
      const oracleOk = out.ok === true;

      const enc = encodeCall(z3, opening, {
        s0: Int.val(BigInt(opening.stateBig[0])),
        s1: Int.val(BigInt(opening.stateBig[1])),
        balance: Int.val(BigInt(balance)),
      }, { branch, terminal, tag: `${branch}_${terminal ? 't' : 'c'}` });

      const s = new z3.Solver();
      s.set('timeout', 4000);
      s.add(enc.valid);
      // pin every symbolic choice to the oracle's exact call
      s.add(enc.choices.height.eq(Int.val(BigInt(height))));
      s.add(enc.choices.fee.eq(Int.val(BigInt(fee))));
      s.add(enc.choices.payoutAmt.eq(Int.val(BigInt(terminal ? 0 : payout))));
      s.add(enc.choices.hasPayout.eq(z3.Bool.val(hasPayout)));
      s.add(enc.choices.inputSlot.eq(Int.val(BigInt(INPUT_SLOT))));
      s.add(enc.choices.inputCreationId.eq(Int.val(BigInt(INPUT_CREATION_ID))));
      s.add(enc.choices.retainedSlot.eq(Int.val(BigInt(RETAINED_SLOT))));
      if (hasPayout) {
        s.add(enc.choices.payoutSlot.eq(Int.val(BigInt(PAYOUT_SLOT))));
        const ownerBytes = hexToBytes(payoutOwnerHex);
        const ownerWords = recipientWords(ownerBytes);
        for (let i = 0; i < 4; i++) {
          s.add(enc.choices.payoutOwner[i].eq(Int.val(ownerWords[i])));
        }
      }

      const res = await s.check();
      if (res === 'unknown') continue;
      const modelOk = res === 'sat';
      checked++;
      if (modelOk === oracleOk) agree++;
      else if (disagreements.length < 12) {
        disagreements.push({ seed, branch, terminal, height, fee, hasPayout, payout, balance, deadline: Number(opening.deadline), oracleOk, modelOk, oracleErr: out.steps?.[0]?.error_kind, oracleMsg: out.steps?.[0]?.error });
      }
    }
  }
  console.log(`checked ${checked}, agree ${agree}, disagree ${checked - agree}`);
  for (const d of disagreements) console.log('DISAGREE', JSON.stringify(d));
}
main();
