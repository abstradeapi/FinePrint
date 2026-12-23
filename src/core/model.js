// Fineprint semantic model: encode one Parano1d call as Z3 constraints.
//
// Must match noid_tx/src/experimental_object.rs (check_call) and
// integer_program.rs (execute) exactly. The oracle (ref/parano1d/oracle) is
// the ground truth for differential tests.

export const MAX_U64 = (1n << 64n) - 1n;

const TWO64 = 1n << 64n;

export function recipientWords(addrBytes) {
  // 32-byte owner -> four little-endian u64 words
  const words = [];
  for (let i = 0; i < 4; i++) {
    let v = 0n;
    for (let j = 7; j >= 0; j--) v = (v << 8n) | BigInt(addrBytes[i * 8 + j]);
    words.push(v);
  }
  return words;
}

// Build a single-call encoder bound to a z3 context.
//
// Arguments:
//   z3    - {ctx, Int, Bool, And, Or, Not, If, Implies, Eq}
//   opening - decoded opening (from opening.js)
//   pre   - { s0, s1, balance } z3 Int expressions (the state before the call)
//   opts  - { branch: 'claim'|'recovery', terminal: boolean, recipientWords?: BigInt[4] }
//
// Returns { pre: [z3 bools that must hold for a valid call], post: {s0,s1,balance},
//           take, retained, regs, choices }
export function encodeCall(z3, opening, pre, opts) {
  const { Int, Bool, And, Or, Not, If, Implies, Eq } = z3;
  const branch = opts.branch; // 'claim' or 'recovery'
  const terminal = opts.terminal; // boolean
  const beforeDeadline = branch === 'claim';
  const bdInt = beforeDeadline ? 1 : 0;
  const termInt = terminal ? 1 : 0;

  const preconditions = [];
  const push = (b) => preconditions.push(b);

  const maxFee = BigInt(opening.maxFee);
  const minRetained = BigInt(opening.minRetained);
  const maxPayout = BigInt(opening.maxPayout);
  const deadline = BigInt(opening.deadline);
  const anyRecipient = opening.flags.unrestrictedPayoutRecipient;

  // ---- attacker's free choices for this call ----
  const tag = opts.tag || `${branch}_${terminal ? 't' : 'c'}`;
  const height = Int.const(`height_${tag}`);
  push(height.ge(0));
  push(height.le(MAX_U64));
  // Branch height constraint: claim branch requires height < deadline, recovery >= deadline.
  if (branch === 'claim') push(height.lt(Int.val(deadline)));
  else push(height.ge(Int.val(deadline)));

  const fee = Int.const(`fee_${tag}`);
  push(fee.ge(0));
  push(fee.le(Int.val(maxFee)));

  // has_payout: only possible on a continuing call.
  let hasPayout; // z3 bool
  const payoutAmt = Int.const(`payout_${tag}`);
  if (terminal) {
    // A terminal close must have no second output (check_call Shape check).
    hasPayout = Bool.val(false);
    push(payoutAmt.eq(Int.val(0)));
  } else {
    hasPayout = Bool.const(`hasPayout_${tag}`);
    push(Implies(hasPayout, payoutAmt.ge(0)));
    push(Implies(hasPayout, payoutAmt.le(Int.val(maxPayout))));
    push(Implies(Not(hasPayout), payoutAmt.eq(Int.val(0))));
  }

  // payout_owner words (symbolic; constrained to the policy recipient when required).
  // With no second output the interpreter reads outputs[1].owner, the zero dummy
  // address, so all four words are zero.
  const payoutOwner = [0, 1, 2, 3].map((i) => Int.const(`payoutOwner${i}_${tag}`));
  for (const w of payoutOwner) {
    push(Implies(hasPayout, And(w.ge(0), w.le(MAX_U64))));
    push(Implies(Not(hasPayout), w.eq(Int.val(0))));
  }
  if (!anyRecipient && !terminal) {
    // Continuing payout must go to recipient_at(height).
    const rw = opts.recipientWords || openingRecipientWords(opening, branch);
    for (let i = 0; i < 4; i++) {
      push(Implies(hasPayout, payoutOwner[i].eq(Int.val(rw[i]))));
    }
  }

  // slot / creation id choices
  const inputCreationId = Int.const(`inputCreationId_${tag}`);
  const inputSlot = Int.const(`inputSlot_${tag}`);
  const retainedSlot = Int.const(`retainedSlot_${tag}`);
  const payoutSlot = Int.const(`payoutSlot_${tag}`);
  push(inputCreationId.ge(0)); push(inputCreationId.le(MAX_U64));
  push(inputSlot.ge(0)); push(inputSlot.le(Int.val((1n << 32n) - 1n)));
  push(retainedSlot.ge(0)); push(retainedSlot.le(Int.val((1n << 32n) - 1n)));
  push(payoutSlot.ge(0)); push(payoutSlot.le(Int.val((1n << 32n) - 1n)));
  // With no second output, outputs[1] is the zero dummy, so payout_slot reads 0.
  push(Implies(Not(hasPayout), payoutSlot.eq(Int.val(0))));
  // The paged-spend validator rejects input/output slot overlap and duplicate slots.
  push(Not(inputSlot.eq(retainedSlot)));
  push(Implies(hasPayout, And(Not(inputSlot.eq(payoutSlot)), Not(retainedSlot.eq(payoutSlot)))));

  // ---- policy rules from check_call ----
  // modes permit(before_deadline, terminal)
  const permitted = modePermits(opening.modes, beforeDeadline, terminal);
  // The call can only be valid if the policy permits this branch/terminality.
  if (!permitted) {
    push(Bool.val(false)); // impossible: this (branch, terminal) is not allowed
  }

  // retained = input_amount - fee - payout
  const retained = pre.balance.sub(fee).sub(payoutAmt);
  push(retained.ge(0));

  if (!terminal) {
    // Reserve: successor retained >= min_retained
    push(retained.ge(Int.val(minRetained)));
    // Payout <= max_payout already guarded
  }

  // ---- execute the 16-instruction program ----
  const regs = [
    pre.s0, pre.s1,
    Int.val(0), // scratch0 starts at 0 each call
    Int.val(0), // scratch1
  ];

  const operandsFor = (immediate) => [
    regs[0], regs[1], regs[2], regs[3],
    Int.val(BigInt(immediate)),
    height,
    fee,
    payoutAmt,
    retained,
    pre.balance,
    Int.val(bigintFromBool(beforeDeadline)),
    Int.val(bigintFromBool(terminal)),
    If(hasPayout, Int.val(1), Int.val(0)),
    Int.val(0),
    Int.val(1),
    Int.val(bigintFromBool(!beforeDeadline)),
    payoutOwner[0], payoutOwner[1], payoutOwner[2], payoutOwner[3],
    inputCreationId,
    inputSlot,
    retainedSlot,
    payoutSlot,
  ];

  for (const ins of opening.program) {
    // predicate value
    let predExpr;
    switch (ins.predicate.source) {
      case 'always': predExpr = Int.val(1); break;
      case 'before_deadline': predExpr = Int.val(bdInt); break;
      case 'terminal': predExpr = Int.val(termInt); break;
      case 'has_payout': predExpr = If(hasPayout, Int.val(1), Int.val(0)); break;
      case 'scratch0': predExpr = regs[2]; break;
      case 'scratch1': predExpr = regs[3]; break;
      default: throw new Error(`unknown predicate source ${ins.predicate.source}`);
    }
    // NonBooleanPredicate: predicate value must be 0 or 1 when the predicate is
    // from a scratch register (the others are always boolean by construction).
    if (ins.predicate.source === 'scratch0' || ins.predicate.source === 'scratch1') {
      push(Or(predExpr.eq(Int.val(0)), predExpr.eq(Int.val(1))));
    }
    const predIsTrue = predExpr.eq(Int.val(1));
    // Instruction executes when (pred==1) != inverted.
    const active = ins.predicate.inverted ? Not(predIsTrue) : predIsTrue;

    const ops = operandsFor(ins.immediate);
    const left = ops[OPERAND_INDEX[ins.left]];
    const right = ops[OPERAND_INDEX[ins.right]];
    const dIdx = REG_INDEX[ins.destination];
    const oldDest = regs[dIdx];

    let newDest;
    switch (ins.opcode) {
      case 'keep':
        newDest = oldDest;
        break;
      case 'move':
        newDest = If(active, left, oldDest);
        break;
      case 'add': {
        push(Implies(active, left.add(right).le(Int.val(MAX_U64))));
        newDest = If(active, left.add(right), oldDest);
        break;
      }
      case 'subtract': {
        push(Implies(active, left.ge(right)));
        newDest = If(active, left.sub(right), oldDest);
        break;
      }
      case 'min':
        newDest = If(active, If(left.le(right), left, right), oldDest);
        break;
      case 'max':
        newDest = If(active, If(left.ge(right), left, right), oldDest);
        break;
      case 'less_than':
        newDest = If(active, If(left.lt(right), Int.val(1), Int.val(0)), oldDest);
        break;
      case 'equal':
        newDest = If(active, If(left.eq(right), Int.val(1), Int.val(0)), oldDest);
        break;
      case 'assert_equal': {
        push(Implies(active, left.eq(right)));
        newDest = oldDest;
        break;
      }
      case 'assert_less_or_equal': {
        push(Implies(active, left.le(right)));
        newDest = oldDest;
        break;
      }
      default:
        throw new Error(`unknown opcode ${ins.opcode}`);
    }
    regs[dIdx] = newDest;
  }

  // Post-state: state0/state1 become regs[0], regs[1]; scratch is discarded.
  // After the call, the successor holds `retained` as its balance.
  const take = terminal ? retained : If(hasPayout, payoutAmt, Int.val(0));

  return {
    preconditions,
    valid: And(...preconditions),
    post: { s0: regs[0], s1: regs[1], balance: retained },
    take,
    retained,
    choices: { height, fee, payoutAmt, hasPayout, payoutOwner, inputCreationId, inputSlot, retainedSlot, payoutSlot },
    regs,
  };
}

export const OPERAND_INDEX = {
  state0: 0, state1: 1, scratch0: 2, scratch1: 3, immediate: 4, height: 5,
  fee: 6, payout: 7, retained: 8, input_amount: 9, before_deadline: 10,
  terminal: 11, has_payout: 12, zero: 13, one: 14, after_deadline: 15,
  payout_owner0: 16, payout_owner1: 17, payout_owner2: 18, payout_owner3: 19,
  input_creation_id: 20, input_slot: 21, retained_slot: 22, payout_slot: 23,
};

export const REG_INDEX = { state0: 0, state1: 1, scratch0: 2, scratch1: 3 };

export function modePermits(modes, beforeDeadline, terminal) {
  let bit;
  if (beforeDeadline && !terminal) bit = 1;
  else if (beforeDeadline && terminal) bit = 2;
  else if (!beforeDeadline && !terminal) bit = 4;
  else bit = 8;
  return (modes & bit) !== 0;
}

function bigintFromBool(b) { return b ? 1n : 0n; }

export function openingRecipientWords(opening, branch) {
  const bytes = branch === 'claim' ? opening.claimRecipient : opening.recoveryRecipient;
  return recipientWords(bytes);
}
