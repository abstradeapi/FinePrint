// Replay a counterexample trace against the official Rust interpreter (the
// oracle) before a Broken verdict is shown as confirmed. Per the plan: never
// show an unreplayed counterexample as confirmed.

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hexToBytes } from './opening.js';
import { recipientWords } from './model.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORACLE_BIN = path.resolve(__dirname, '../../ref/parano1d/target/debug/oracle');

function addrHexToBytes(hex) {
  return hexToBytes(hex);
}

function traceToOracleCalls(trace, opening) {
  return trace.calls.map((c) => {
    const terminal = !!c.terminal;
    const hasPayout = terminal ? false : !!c.hasPayout;
    let payoutOwner = '00'.repeat(32);
    if (hasPayout && c.payoutOwner) {
      // words are little-endian u64s; rebuild 32-byte address
      const bytes = new Uint8Array(32);
      for (let w = 0; w < 4; w++) {
        let v = BigInt(c.payoutOwner[w]);
        for (let j = 0; j < 8; j++) { bytes[w * 8 + j] = Number(v & 0xffn); v >>= 8n; }
      }
      payoutOwner = Buffer.from(bytes).toString('hex');
    }
    return {
      height: Number(c.height),
      terminal,
      fee: Number(c.fee),
      payout: Number(c.payout || 0),
      has_payout: hasPayout,
      payout_owner: payoutOwner,
      input_slot: Number(c.inputSlot ?? 1),
      input_creation_id: Number(c.inputCreationId ?? 7),
      retained_slot: Number(c.retainedSlot ?? 2),
      payout_slot: Number(c.payoutSlot ?? 3),
    };
  });
}

export function replayCounterexample(openingHex, balance, trace) {
  const calls = traceToOracleCalls(trace, null);
  const input = JSON.stringify({
    cmd: 'run', opening_hex: openingHex, input_amount: Number(balance), calls,
  });
  let out;
  try {
    out = execFileSync(ORACLE_BIN, [], { input, encoding: 'utf8', maxBuffer: 1 << 24 });
  } catch (e) {
    return { confirmed: false, reason: 'oracle could not run: ' + e.message };
  }
  const parsed = JSON.parse(out);
  if (!parsed.ok) {
    return { confirmed: false, reason: 'oracle rejected the trace', detail: parsed };
  }
  // Confirm at least the claimed effect: sum of what the other side takes.
  const last = parsed.steps[parsed.steps.length - 1];
  return {
    confirmed: true,
    oracle: parsed,
    // total extracted by the other side over the trace (payouts + terminal close retained)
    extracted: parsed.steps.reduce((acc, s) => {
      if (!s.ok) return acc;
      if (s.terminal) return acc + BigInt(s.retained);
      return acc + (s.has_payout ? BigInt(s.payout) : 0n);
    }, 0n).toString(),
  };
}
