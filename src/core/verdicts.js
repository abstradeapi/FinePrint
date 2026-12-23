// Fineprint verdict orchestration: given a decoded opening, a role, and a
// funding amount, run the six questions and produce role-scoped verdicts.

import { loadZ3 } from './z3.js';
import {
  qSingleCallTake, qCloseTakeAll, qReserveBreach, qPaidBeforeDeadline, qFeeDrain,
} from './properties.js';
import { modePermits, recipientWords } from './model.js';
import { hexToBytes } from './opening.js';

// The "other side" relative to the selected role.
function otherBranch(role) {
  return role === 'claim' ? 'recovery' : 'claim';
}

// Threshold the user was told about: use max_payout as the advertised per-call
// ceiling, and min_retained as the stated reserve.
export async function runVerdicts(opening, role, balance, opts = {}) {
  const z3 = await loadZ3(opts.timeoutMs || 5000);
  const other = otherBranch(role);
  const results = [];

  // Q1: can other side take more than the advertised per-call cap in one call?
  const perCallCap = BigInt(opening.maxPayout);
  if (perCallCap > 0n) {
    const r = await qSingleCallTake(z3, opening, other, perCallCap, balance);
    results.push(withQuestion(r, {
      id: 'single_call_take', other,
      question: `Can the ${other} side take more than ${perCallCap} micronoid in one call?`,
      assumptions: assumptionsFor(opening, role),
    }));
  }

  // Q2: can other side close and take the whole balance?
  if (modePermits(opening.modes, other === 'claim', true)) {
    const r = await qCloseTakeAll(z3, opening, other, balance);
    results.push(withQuestion(r, {
      id: 'close_take_all', other,
      question: `Can the ${other} side close the contract and take the whole remaining balance?`,
      assumptions: assumptionsFor(opening, role),
    }));
  } else {
    results.push(withQuestion({ verdict: 'proven' }, {
      id: 'close_take_all', other,
      question: `Can the ${other} side close the contract and take the whole remaining balance?`,
      assumptions: assumptionsFor(opening, role),
    }));
  }

  // Q3: can the reserve fall below min_retained?
  if (opening.minRetained > 0n) {
    const r = await qReserveBreach(z3, opening, other, balance);
    results.push(withQuestion(r, {
      id: 'reserve_breach', other,
      question: `Can the ${other} side push the retained balance below the stated reserve of ${opening.minRetained}?`,
      assumptions: assumptionsFor(opening, role),
    }));
  }

  // Q4: can the other side get paid before the deadline?
  const r4 = await qPaidBeforeDeadline(z3, opening, role, balance);
  results.push(withQuestion(r4, {
    id: 'paid_before_deadline', other,
    question: `Can the ${other} side get paid before the deadline height ${opening.deadline}?`,
    assumptions: assumptionsFor(opening, role),
  }));

  // Q5: can fees alone drain the contract (bounded)?
  const r5 = await qFeeDrain(z3, opening, role, balance, opts.depth || 3);
  results.push({
    id: 'fee_drain', other,
    question: `Can fees alone drain the contract across permitted calls?`,
    verdict: r5.verdict === 'broken' ? 'broken' : 'unknown',
    bounded: true,
    note: r5.verdict === 'broken' ? undefined : r5.note,
    trace: r5.trace,
    assumptions: assumptionsFor(opening, role),
  });

  // Confirm each Broken trace against the official interpreter before it is
  // shown as confirmed. An unreplayed counterexample is downgraded to unknown.
  if (opts.openingHex && opts.replay !== false) {
    const { replayCounterexample } = await import('./replay.js');
    for (const v of results) {
      if (v.verdict !== 'broken' || !v.trace) continue;
      const rep = replayCounterexample(opts.openingHex, balance, v.trace);
      v.replay = rep;
      if (!rep.confirmed) {
        v.verdict = 'unknown';
        v.note = 'counterexample could not be replayed against the official interpreter: ' + rep.reason;
      }
    }
  }

  return results;
}

function withQuestion(r, meta) {
  return { ...meta, verdict: r.verdict, trace: r.trace };
}

function assumptionsFor(opening, role) {
  const a = [
    'A call is valid only if the official interpreter would accept it (balance, policy, program assertions).',
    `The ${role} side is assumed to be able to submit any call the policy permits at any height it chooses.`,
    'Slot indices and creation ids are chosen by the caller and do not change value totals.',
  ];
  if (opening.flags.unrestrictedPayoutRecipient) a.push('Any continuing payout may go to an arbitrary recipient (ANY_PAYOUT_RECIPIENT).');
  return a;
}
