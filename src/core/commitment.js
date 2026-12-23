// Identity check: recompute the 32-byte root commitment and o1… address from
// the 699-byte opening using the official Poseidon2b code compiled to WASM.
// Works in Node (reads the .wasm from disk) and in the browser (fetches it).
import { hexToBytes, bytesToHex, OPENING_BYTES } from './opening.js';

const WASM_URL = new URL('./assets/wasmcommit.wasm', import.meta.url);

let _wasmPromise = null;
async function loadWasmBytes() {
  if (typeof process !== 'undefined' && process.versions && process.versions.node) {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    return readFileSync(fileURLToPath(WASM_URL));
  }
  const res = await fetch(WASM_URL);
  return res.arrayBuffer();
}

function loadWasm() {
  if (!_wasmPromise) {
    _wasmPromise = loadWasmBytes().then(async (buf) => {
      const { instance } = await WebAssembly.instantiate(buf, {});
      return instance.exports;
    });
  }
  return _wasmPromise;
}

export async function computeRoot(openingHexOrBytes) {
  const bytes = typeof openingHexOrBytes === 'string' ? hexToBytes(openingHexOrBytes) : openingHexOrBytes;
  if (bytes.length !== OPENING_BYTES) throw new Error('opening must be 699 bytes');
  const wasm = await loadWasm();
  const mem = wasm.memory;
  const inPtr = 1024;
  const outPtr = 2048;
  new Uint8Array(mem.buffer, inPtr, OPENING_BYTES).set(bytes);
  const ok = wasm.root_from_opening(inPtr, OPENING_BYTES, outPtr);
  if (!ok) throw new Error('wasm rejected opening');
  return new Uint8Array(mem.buffer, outPtr, 32).slice();
}

export async function computeCodeId(openingHexOrBytes) {
  const bytes = typeof openingHexOrBytes === 'string' ? hexToBytes(openingHexOrBytes) : openingHexOrBytes;
  const wasm = await loadWasm();
  const mem = wasm.memory;
  const inPtr = 1024;
  const outPtr = 2048;
  new Uint8Array(mem.buffer, inPtr, OPENING_BYTES).set(bytes);
  const ok = wasm.code_id_from_opening(inPtr, OPENING_BYTES, outPtr);
  if (!ok) throw new Error('wasm rejected opening');
  return new Uint8Array(mem.buffer, outPtr, 32).slice();
}

// bech32m encode 32 bytes with HRP "o" -> "o1…" (matches noid_poseidon2b::Address)
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
function bech32Polymod(values) {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= GEN[i];
  }
  return chk;
}
function hrpExpand(hrp) {
  const out = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}
function convertBits(data, frombits, tobits, pad = true) {
  let acc = 0, bits = 0;
  const out = [];
  const maxv = (1 << tobits) - 1;
  for (const value of data) {
    acc = (acc << frombits) | value;
    bits += frombits;
    while (bits >= tobits) { bits -= tobits; out.push((acc >> bits) & maxv); }
  }
  if (pad && bits > 0) out.push((acc << (tobits - bits)) & maxv);
  return out;
}
export function addressToBech32(bytes, hrp = 'o') {
  const data = convertBits(Array.from(bytes), 8, 5, true);
  const values = [...hrpExpand(hrp), ...data];
  const polymod = bech32Polymod([...values, 0, 0, 0, 0, 0, 0]) ^ 0x2bc830a3; // bech32m const
  const checksum = [];
  for (let i = 0; i < 6; i++) checksum.push((polymod >> (5 * (5 - i))) & 31);
  let out = hrp + '1';
  for (const d of [...data, ...checksum]) out += CHARSET[d];
  return out;
}
