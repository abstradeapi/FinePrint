// Fineprint core: decode the 699-byte Parano1d ABI 3 contract opening.
// Mirrors noid_tx/src/experimental_object.rs and integer_program.rs field layout.
//
// Layout (little-endian):
//   0..8     magic "NOIDOBJ3"
//   8..10    u16 abi version (=3)
//   10..522  16 instructions x 32 bytes (two 16-byte LE fields each)
//   522..538 16-byte state (u64 state0 | u64 state1 << 64)
//   538..570 32-byte claim_authority
//   570..602 32-byte recovery_authority
//   602..610 u64 deadline
//   610..642 32-byte claim_recipient
//   642..674 32-byte recovery_recipient
//   674..682 u64 max_fee
//   682..690 u64 min_retained
//   690..698 u64 max_payout
//   698..699 u8 modes

export const OPENING_BYTES = 699;
export const MAGIC = 'NOIDOBJ3';
export const ABI_VERSION = 3;

export const OPCODES = [
  'keep', 'move', 'add', 'subtract', 'min', 'max',
  'less_than', 'equal', 'assert_equal', 'assert_less_or_equal',
];

export const REGISTERS = ['state0', 'state1', 'scratch0', 'scratch1'];

export const OPERANDS = [
  'state0', 'state1', 'scratch0', 'scratch1', 'immediate', 'height', 'fee',
  'payout', 'retained', 'input_amount', 'before_deadline', 'terminal',
  'has_payout', 'zero', 'one', 'after_deadline', 'payout_owner0',
  'payout_owner1', 'payout_owner2', 'payout_owner3', 'input_creation_id',
  'input_slot', 'retained_slot', 'payout_slot',
];

export const PREDICATE_SOURCES = [
  'always', 'before_deadline', 'terminal', 'has_payout', 'scratch0', 'scratch1',
];

export const MODE_BITS = {
  CLAIM_CONTINUE: 1,
  CLAIM_CLOSE: 2,
  RECOVERY_CONTINUE: 4,
  RECOVERY_CLOSE: 8,
  ANY_PAYOUT_RECIPIENT: 16,
};
export const VALID_MODES = 31;

export class OpeningError extends Error {}

function hexToBytes(hex) {
  const clean = hex.trim().replace(/^0x/i, '');
  if (clean.length % 2 !== 0) throw new OpeningError('hex length must be even');
  if (!/^[0-9a-fA-F]*$/.test(clean)) throw new OpeningError('invalid hex characters');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

function readU64LE(b, off) {
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[off + i]);
  return v;
}

function u128FromLE(b, off) {
  let v = 0n;
  for (let i = 15; i >= 0; i--) v = (v << 8n) | BigInt(b[off + i]);
  return v;
}

function ascii(b, off, len) {
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(b[off + i]);
  return s;
}

export function decodeInstruction(word0, imm) {
  if (word0 >> 20n !== 0n) return null;
  if (imm > 0xffffffffffffffffn) return null;
  const opcodeIndex = Number(word0 & 15n);
  const opcode = OPCODES[opcodeIndex];
  if (!opcode) return null;
  const destination = REGISTERS[Number((word0 >> 4n) & 3n)];
  const left = OPERANDS[Number((word0 >> 6n) & 31n)];
  const right = OPERANDS[Number((word0 >> 11n) & 31n)];
  const predSource = PREDICATE_SOURCES[Number((word0 >> 16n) & 7n)];
  if (!left || !right || !predSource) return null;
  return {
    index: opcodeIndex,
    opcode,
    destination,
    left,
    right,
    predicate: { source: predSource, inverted: (word0 & (1n << 19n)) !== 0n },
    immediate: imm,
  };
}

export function decodeOpening(input) {
  const bytes = typeof input === 'string' ? hexToBytes(input) : input;
  if (bytes.length !== OPENING_BYTES) {
    throw new OpeningError(`opening must be ${OPENING_BYTES} bytes, got ${bytes.length}`);
  }
  if (ascii(bytes, 0, 8) !== MAGIC) throw new OpeningError('bad magic (expected NOIDOBJ3)');
  const version = bytes[8] | (bytes[9] << 8);
  if (version !== ABI_VERSION) throw new OpeningError(`unsupported ABI version ${version}`);

  const program = [];
  for (let i = 0; i < 16; i++) {
    const off = 10 + i * 32;
    const word0 = u128FromLE(bytes, off);
    const imm = u128FromLE(bytes, off + 16);
    const ins = decodeInstruction(word0, imm);
    if (!ins) throw new OpeningError(`invalid instruction encoding at step ${i}`);
    ins.step = i;
    program.push(ins);
  }

  const stateWord = u128FromLE(bytes, 522);
  const state = [Number(stateWord & 0xffffffffffffffffn), Number((stateWord >> 64n) & 0xffffffffffffffffn)];
  // store as BigInt too for lossless u64 math
  const stateBig = [stateWord & 0xffffffffffffffffn, (stateWord >> 64n) & 0xffffffffffffffffn];

  const claimAuthority = bytes.slice(538, 570);
  const recoveryAuthority = bytes.slice(570, 602);
  const deadline = readU64LE(bytes, 602);
  const claimRecipient = bytes.slice(610, 642);
  const recoveryRecipient = bytes.slice(642, 674);
  const maxFee = readU64LE(bytes, 674);
  const minRetained = readU64LE(bytes, 682);
  const maxPayout = readU64LE(bytes, 690);
  const modes = bytes[698];

  if (modes & ~VALID_MODES) throw new OpeningError(`invalid modes byte 0x${modes.toString(16)}`);

  return {
    abiVersion: version,
    raw: bytes,
    program,
    state,
    stateBig,
    claimAuthority,
    recoveryAuthority,
    deadline,
    claimRecipient,
    recoveryRecipient,
    maxFee,
    minRetained,
    maxPayout,
    modes,
    flags: {
      claimCanContinue: (modes & MODE_BITS.CLAIM_CONTINUE) !== 0,
      claimCanClose: (modes & MODE_BITS.CLAIM_CLOSE) !== 0,
      recoveryCanContinue: (modes & MODE_BITS.RECOVERY_CONTINUE) !== 0,
      recoveryCanClose: (modes & MODE_BITS.RECOVERY_CLOSE) !== 0,
      unrestrictedPayoutRecipient: (modes & MODE_BITS.ANY_PAYOUT_RECIPIENT) !== 0,
    },
  };
}

export function encodeOpening(opening) {
  const b = new Uint8Array(OPENING_BYTES);
  for (let i = 0; i < 8; i++) b[i] = MAGIC.charCodeAt(i);
  b[8] = ABI_VERSION & 0xff;
  b[9] = (ABI_VERSION >> 8) & 0xff;
  const writeU128LE = (off, v) => {
    let x = v;
    for (let i = 0; i < 16; i++) { b[off + i] = Number(x & 0xffn); x >>= 8n; }
  };
  for (let i = 0; i < 16; i++) {
    const ins = opening.program[i];
    const word0 = BigInt(ins.index)
      | (BigInt(REGISTERS.indexOf(ins.destination)) << 4n)
      | (BigInt(OPERANDS.indexOf(ins.left)) << 6n)
      | (BigInt(OPERANDS.indexOf(ins.right)) << 11n)
      | (BigInt(PREDICATE_SOURCES.indexOf(ins.predicate.source)) << 16n)
      | ((ins.predicate.inverted ? 1n : 0n) << 19n);
    writeU128LE(10 + i * 32, word0);
    writeU128LE(10 + i * 32 + 16, BigInt(ins.immediate));
  }
  const s0 = BigInt(opening.stateBig[0]);
  const s1 = BigInt(opening.stateBig[1]);
  writeU128LE(522, s0 | (s1 << 64n));
  b.set(opening.claimAuthority, 538);
  b.set(opening.recoveryAuthority, 570);
  const writeU64 = (off, v) => { let x = BigInt(v); for (let i = 0; i < 8; i++) { b[off + i] = Number(x & 0xffn); x >>= 8n; } };
  writeU64(602, opening.deadline);
  b.set(opening.claimRecipient, 610);
  b.set(opening.recoveryRecipient, 642);
  writeU64(674, opening.maxFee);
  writeU64(682, opening.minRetained);
  writeU64(690, opening.maxPayout);
  b[698] = opening.modes;
  return b;
}

export { hexToBytes, u128FromLE, readU64LE };
