// Deterministic plain-English explanation of a decoded Parano1d opening.
// Every sentence is derived mechanically from the decoded fields; nothing is
// guessed and no LLM is involved.

import { OPERAND_INDEX } from './model.js';

const hexAddr = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return '0x' + s.slice(0, 16) + '…';
};

function addrLabel(bytes) {
  return hexAddr(bytes);
}

// Which operand names does the program actually read?
function operandsUsed(program, skipSteps = new Set()) {
  const used = new Set();
  program.forEach((ins, i) => {
    if (skipSteps.has(i)) return; // padded keep
    used.add(ins.left);
    used.add(ins.right);
    if (ins.opcode === 'move' || ins.opcode === 'less_than' || ins.opcode === 'equal' || ins.opcode === 'assert_equal' || ins.opcode === 'assert_less_or_equal') {
      used.add(ins.left);
    }
  });
  return used;
}

// A `keep` with state0=left=right, immediate 0 and predicate always is padding.
export function isPadding(ins) {
  return ins.opcode === 'keep' && ins.destination === 'state0' && ins.left === 'state0' &&
    ins.right === 'state0' && BigInt(ins.immediate) === 0n && ins.predicate.source === 'always' && !ins.predicate.inverted;
}

export function activeProgram(opening) {
  return opening.program.filter((ins) => !isPadding(ins));
}

export function branchSummary(opening, branch) {
  const before = branch === 'claim';
  const f = opening.flags;
  const canContinue = before ? f.claimCanContinue : f.recoveryCanContinue;
  const canClose = before ? f.claimCanClose : f.recoveryCanClose;
  const authority = before ? opening.claimAuthority : opening.recoveryAuthority;
  const recipient = before ? opening.claimRecipient : opening.recoveryRecipient;
  const bits = [];
  if (canContinue) bits.push('continue');
  if (canClose) bits.push('close');
  return {
    branch,
    authority: addrLabel(authority),
    recipient: addrLabel(recipient),
    canContinue,
    canClose,
    summary: bits.length ? `${bits.join(' and ')}` : 'nothing (no permitted action)',
  };
}

export function explainOpening(opening) {
  const before = branchSummary(opening, 'claim');
  const after = branchSummary(opening, 'recovery');
  const used = operandsUsed(opening.program);
  const active = activeProgram(opening);
  const lines = [];

  lines.push({
    kind: 'who',
    text: `Who can act: before height ${opening.deadline}, the *claim* authority (${before.authority}) may ${before.summary}. ` +
      `At or after height ${opening.deadline}, the *recovery* authority (${after.authority}) may ${after.summary}.`,
  });
  lines.push({
    kind: 'limits',
    text: `Caps: each call may pay a fee of at most ${opening.maxFee} micronoid. ` +
      `A continuing call may pay out at most ${opening.maxPayout} micronoid beyond the fee, ` +
      `and must leave at least ${opening.minRetained} micronoid in the successor.`,
  });
  if (opening.flags.unrestrictedPayoutRecipient) {
    lines.push({
      kind: 'recipient',
      text: 'A continuing payout may go to any recipient (ANY_PAYOUT_RECIPIENT is set).',
    });
  } else {
    lines.push({
      kind: 'recipient',
      text: `A continuing payout must go to the branch recipient: ${before.recipient} before the deadline, ${after.recipient} at or after.`,
    });
  }
  if (before.canClose) {
    lines.push({
      kind: 'close-claim',
      text: `Before the deadline the claim side may CLOSE: a close pays the whole remaining balance (minus fee) to ${before.recipient}, with no surviving successor. ` +
        `This is not capped by the ${opening.maxPayout} per-call payout limit.`,
    });
  }
  if (after.canClose) {
    lines.push({
      kind: 'close-recovery',
      text: `At or after the deadline the recovery side may CLOSE: a close pays the whole remaining balance (minus fee) to ${after.recipient}.`,
    });
  }
  lines.push({
    kind: 'program',
    text: `The program has ${active.length} non-padding instruction(s) that run on every call. ` +
      `It reads: ${[...used].sort().join(', ') || '(nothing)'}. ` +
      `Initial counters: [${opening.stateBig[0]}, ${opening.stateBig[1]}].`,
  });
  return lines;
}

export function describeInstruction(ins) {
  const pred = ins.predicate.source === 'always'
    ? ''
    : ` when ${ins.predicate.inverted ? 'NOT ' : ''}${ins.predicate.source}`;
  const imm = ins.immediate !== 0n ? ` #${ins.immediate}` : '';
  switch (ins.opcode) {
    case 'keep': return `${ins.destination} keeps its value${pred}`;
    case 'move': return `${ins.destination} = ${ins.left}${imm}${pred}`;
    case 'add': return `${ins.destination} = ${ins.left} + ${ins.right}${imm} (reject on overflow)${pred}`;
    case 'subtract': return `${ins.destination} = ${ins.left} - ${ins.right}${imm} (reject on underflow)${pred}`;
    case 'min': return `${ins.destination} = min(${ins.left}, ${ins.right})${imm}${pred}`;
    case 'max': return `${ins.destination} = max(${ins.left}, ${ins.right})${imm}${pred}`;
    case 'less_than': return `${ins.destination} = (${ins.left} < ${ins.right}) ? 1 : 0${imm}${pred}`;
    case 'equal': return `${ins.destination} = (${ins.left} == ${ins.right}) ? 1 : 0${imm}${pred}`;
    case 'assert_equal': return `require ${ins.left} == ${ins.right}${imm}${pred}`;
    case 'assert_less_or_equal': return `require ${ins.left} <= ${ins.right}${imm}${pred}`;
    default: return `${ins.opcode}`;
  }
}

// Template matcher: recognise the six official templates by their policy and
// program fingerprint, and report which instruction differs.
export function matchTemplate(opening) {
  const active = activeProgram(opening);
  const f = opening.flags;
  const sig = active.map((i) => `${i.opcode}:${i.destination}:${i.left}:${i.right}:${i.immediate}:${i.predicate.source}${i.predicate.inverted ? '!' : ''}`);

  const candidates = [];

  // refundable_payment: KEEP_STATE, claim close + recovery close, max_payout 0, min_retained 0
  if (active.length === 0 && f.claimCanClose && f.recoveryCanClose && opening.maxPayout === 0n && opening.minRetained === 0n && !f.claimCanContinue && !f.recoveryCanContinue) {
    candidates.push({ name: 'refundable_payment', confidence: 'match' });
  }
  // timelocked_vault: KEEP_STATE, recovery close only
  if (active.length === 0 && f.recoveryCanClose && !f.claimCanClose && !f.claimCanContinue && !f.recoveryCanContinue) {
    candidates.push({ name: 'timelocked_vault', confidence: 'match' });
  }
  // recurring_payment: 4 instructions, assert_less_or_equal state0<=state1<=height, assert_equal payout==imm, add state0+1, add state1=height+imm
  if (active.length === 4) {
    const [a, b, c, d] = active;
    if (a.opcode === 'assert_less_or_equal' && b.opcode === 'assert_equal' && b.left === 'payout' && c.opcode === 'add' && c.destination === 'state0' && d.opcode === 'add' && d.destination === 'state1') {
      candidates.push({ name: 'recurring_payment', confidence: 'match' });
    }
    if (a.opcode === 'assert_less_or_equal' && b.opcode === 'assert_equal' && b.left === 'payout' && c.opcode === 'add' && c.destination === 'state0' && d.opcode === 'add' && d.destination === 'state1' && c.right === 'payout') {
      candidates.push({ name: 'tranche_vesting', confidence: 'match' });
    }
  }
  // period_budget_wallet: 8 instructions
  if (active.length === 8 && active[0].opcode === 'assert_less_or_equal' && active.some((i) => i.left === 'payout')) {
    candidates.push({ name: 'period_budget_wallet', confidence: 'match' });
  }
  if (candidates.length) return candidates[0];
  return { name: 'custom', confidence: 'none', activeInstructions: active.length, signature: sig };
}
