#!/usr/bin/env bash
# Reconstruct the reference oracle and the WASM commitment module from the
# official parano1d repo. Fineprint uses these only for (a) replaying
# counterexamples against the real interpreter and (b) recomputing the o1…
# address with the official Poseidon2b.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
REF="$ROOT/ref/parano1d"

export PATH="$HOME/.cargo/bin:$PATH"

if [ ! -d "$REF/.git" ]; then
  mkdir -p "$ROOT/ref"
  git clone --depth 1 --filter=blob:none --no-checkout https://github.com/ignotusnemo/parano1d.git "$REF"
  cd "$REF"
  git sparse-checkout init --cone
  git sparse-checkout set noid_tx/src noid_core/src noid_poseidon2b/src
  git checkout
fi

cd "$REF"

# Trim the workspace to the crates we need plus our two tools.
python3 - <<'PY'
import re
s = open('Cargo.toml').read()
s = re.sub(r'members = \[[^\]]*\]', 'members = ["noid_core","noid_poseidon2b","noid_tx","oracle","wasmcommit"]', s, count=1)
open('Cargo.toml','w').write(s)
PY

mkdir -p oracle/src wasmcommit/src
cp "$ROOT/tools/oracle/Cargo.toml" oracle/Cargo.toml
cp "$ROOT/tools/oracle/main.rs" oracle/src/main.rs
cp "$ROOT/tools/wasmcommit/Cargo.toml" wasmcommit/Cargo.toml
cp "$ROOT/tools/wasmcommit/lib.rs" wasmcommit/src/lib.rs

cargo build -p oracle
cargo build -p wasmcommit --target wasm32-unknown-unknown --release

mkdir -p "$ROOT/src/core/assets"
cp target/wasm32-unknown-unknown/release/wasmcommit.wasm "$ROOT/src/core/assets/wasmcommit.wasm"

echo "Oracle:  $REF/target/debug/oracle"
echo "WASM:    $ROOT/src/core/assets/wasmcommit.wasm"
