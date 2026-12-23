#!/usr/bin/env node
// fineprint CLI: analyze a Parano1d contract opening.
//   fineprint check <file|hex> [--role payer|claim|recovery] [--balance N]
// Exits non-zero if any verdict for the selected role is Broken.

import { readFileSync } from 'node:fs';
import { decodeOpening, OPENING_BYTES } from '../src/core/opening.js';
import { computeRoot, addressToBech32 } from '../src/core/commitment.js';
import { explainOpening, matchTemplate, activeProgram, describeInstruction } from '../src/core/explain.js';
import { runVerdicts } from '../src/core/verdicts.js';

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0];
  const opts = { role: 'recovery', balance: 1000000000000n, json: false };
  let input;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === '--role') opts.role = args[++i];
    else if (a === '--balance') opts.balance = BigInt(args[++i]);
    else if (a === '--json') opts.json = true;
    else if (a === '--payer') opts.role = 'recovery'; // payer is the recovery side before deadline
    else if (a === '--payee') opts.role = 'claim';
    else if (!input) input = a;
  }
  return { cmd, opts, input };
}

// Map a user-facing label to the internal branch they act on.
function resolveRole(roleLabel) {
  if (roleLabel === 'payer' || roleLabel === 'recovery') return 'recovery';
  if (roleLabel === 'payee' || roleLabel === 'claim') return 'claim';
  if (roleLabel === 'funder' || roleLabel === 'funding') return 'funder';
  return roleLabel;
}

function loadOpening(input) {
  if (!input) throw new Error('no contract file or opening hex given');
  const raw = input.trim();
  if (/^[0-9a-fA-F]+$/.test(raw) && raw.length === OPENING_BYTES * 2) {
    return { hex: raw, source: 'hex' };
  }
  const text = readFileSync(input, 'utf8');
  let obj;
  try { obj = JSON.parse(text); } catch { throw new Error('file is not JSON and not a raw opening hex'); }
  if (obj.opening_hex) return { hex: obj.opening_hex, source: input, meta: obj };
  if (obj.openingHex) return { hex: obj.openingHex, source: input, meta: obj };
  throw new Error('JSON file has no opening_hex field');
}

async function main() {
  const { cmd, opts, input } = parseArgs(process.argv);
  if (cmd !== 'check' && cmd !== 'analyze') {
    console.error('usage: fineprint check <opening.json | opening-hex> [--role payer|payee|recovery|claim] [--balance N]');
    process.exit(2);
  }
  const { hex, source, meta } = loadOpening(input);
  const opening = decodeOpening(hex);
  const rootBytes = await computeRoot(hex);
  const address = addressToBech32(rootBytes);
  const template = matchTemplate(opening);

  if (opts.json) {
    const role = resolveRole(opts.role);
    const verdicts = await runVerdicts(opening, role, opts.balance, { openingHex: hex });
    const out = {
      address, template, role,
      opening: {
        deadline_height: opening.deadline.toString(),
        max_fee: opening.maxFee.toString(),
        min_retained: opening.minRetained.toString(),
        max_payout: opening.maxPayout.toString(),
        modes: opening.modes,
      },
      verdicts: verdicts.map((v) => ({
        id: v.id, question: v.question, verdict: v.verdict,
        trace: v.trace,
        assumptions: v.assumptions,
      })),
    };
    console.log(JSON.stringify(out, jsonReplacer, 2));
    process.exitCode = verdicts.some((v) => v.verdict === 'broken') ? 1 : 0;
    return;
  }

  console.log(`Fineprint — contract check`);
  console.log(`source: ${source}`);
  console.log(`address (recomputed from opening): ${address}`);
  if (meta && meta.address && meta.address !== address) {
    console.log(`  !! MISMATCH: file metadata claims ${meta.address} — doctored or stale file`);
  } else if (meta && meta.address) {
    console.log(`  matches file's claimed address: yes`);
  }
  console.log(`template: ${template.name}${template.confidence === 'match' ? '' : ' (no exact template match)'}`);
  console.log('');

  console.log('Plain-English rules:');
  for (const line of explainOpening(opening)) console.log(`  - ${line.text}`);
  console.log('');

  const active = activeProgram(opening);
  if (active.length) {
    console.log('Program (non-padding instructions):');
    for (const ins of active) console.log(`  ${ins.step}. ${describeInstruction(ins)}`);
    console.log('');
  }

  const role = resolveRole(opts.role);
  if (role === 'funder') {
    console.log('Role = funder. Choose --role payer or --role payee to get role-scoped verdicts.');
  } else {
    console.log(`Verdicts (you are the ${opts.role} side; questions are about the OTHER side):`);
    const verdicts = await runVerdicts(opening, role, opts.balance, { openingHex: hex });
    let broken = false;
    for (const v of verdicts) {
      broken ||= v.verdict === 'broken';
      const tag = v.verdict.toUpperCase();
      console.log(`  [${tag}] ${v.question}`);
      if (v.trace) console.log(`      counterexample: ${JSON.stringify(v.trace, jsonReplacer)}`);
      if (v.note) console.log(`      note: ${v.note}`);
    }
    console.log('');
    console.log('Assumptions:');
    for (const a of verdicts[0]?.assumptions || []) console.log(`  - ${a}`);
    process.exitCode = broken ? 1 : 0;
  }
}

function jsonReplacer(k, v) { return typeof v === 'bigint' ? v.toString() : v; }

main().catch((e) => { console.error('fineprint: ' + e.message); process.exit(2); });
