// Bridge to the Rust reference oracle. Used for test-vector generation and
// differential testing. Not part of the browser product itself.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ORACLE_BIN = path.join(__dirname, 'ref/parano1d/target/debug/oracle');

export function oracle(req) {
  const out = execFileSync(ORACLE_BIN, [], { input: JSON.stringify(req), encoding: 'utf8', maxBuffer: 1 << 24 });
  return JSON.parse(out);
}

export function addrHex(byte) {
  return byte.toString(16).padStart(2, '0').repeat(32);
}

export function oracleDecode(openingHex) {
  return oracle({ cmd: 'decode', opening_hex: openingHex });
}

export function oracleBuild(req) {
  return oracle({ cmd: 'build', ...req });
}

export function oracleRun(openingHex, inputAmount, calls) {
  return oracle({ cmd: 'run', opening_hex: openingHex, input_amount: inputAmount, calls });
}
