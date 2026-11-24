#!/usr/bin/env bash
# Builds the CakePB-CP service's two programs into work/cake/bin/:
#   cake_pb_cp    CakePB-CP, from its generated assembly in cp-solver's lib/
#                 (upstream/cp-solver/lib/: cake_pb_cp.S on x86_64,
#                 cake_pb_cp_arm8.S on arm64) and CakeML's basis_ffi.c at the
#                 commit below, which must be the CakeML commit the assembly
#                 was built with; statically linked on Linux. Only
#                 basis_ffi.c is fetched, into work/cakeml.
#   cake-service  the HTTP service (cake-service/).
#
# Usage: scripts/build-cake.sh
#   Needs git, a C compiler (on Linux, with static glibc: libc6-dev) and
#   cargo.
set -euo pipefail

cakeml_url=https://github.com/CakeML/cakeml.git
cakeml_commit=930601d6ae7454bd11cf504da00d114692cf9d54

root="$(cd "$(dirname "$0")/.." && pwd)"
src="$root/work/cakeml"
bin="$root/work/cake/bin"

case "$(uname -m)" in
    x86_64) asm=upstream/cp-solver/lib/cake_pb_cp.S ;;
    aarch64|arm64) asm=upstream/cp-solver/lib/cake_pb_cp_arm8.S ;;
    *) echo "no CakePB-CP assembly for $(uname -m)" >&2; exit 1 ;;
esac
[ -f "$root/$asm" ] || { echo "$asm is missing: git submodule update --init upstream/cp-solver" >&2; exit 1; }

[ -d "$src/.git" ] || git init -q "$src"
if [ "$(git -C "$src" rev-parse -q --verify HEAD 2> /dev/null)" != "$cakeml_commit" ]; then
    git -C "$src" sparse-checkout set --no-cone /basis/basis_ffi.c
    git -C "$src" fetch -q --depth 1 --filter=blob:none --no-tags "$cakeml_url" "$cakeml_commit"
    git -C "$src" checkout -q --force --detach FETCH_HEAD
fi

static=-static
[ "$(uname -s)" = Darwin ] && static=""   # macOS has no static libc
mkdir -p "$bin"
"${CC:-cc}" $static -O2 -o "$bin/cake_pb_cp" "$src/basis/basis_ffi.c" "$root/$asm" -lm
built="$(CML_HEAP_SIZE=16 CML_STACK_SIZE=16 "$bin/cake_pb_cp" 2>&1 | sed -n 's/^CakeML: *//p' || true)"
if [ "$built" != "$cakeml_commit" ]; then
    rm -f "$bin/cake_pb_cp"
    echo "$asm was built with CakeML ${built:-(unknown)}, not $cakeml_commit: set cakeml_commit to match" >&2
    exit 1
fi
echo "== cake_pb_cp: $asm, CakeML ${cakeml_commit:0:7}"

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/veripb-wasm-target}"
(cd "$root/cake-service" && cargo build --release --locked)
# A new file, not one overwritten in place: macOS kills a signed binary
# whose contents change under its cached signature.
rm -f "$bin/cake-service"
cp "$CARGO_TARGET_DIR/release/cake-service" "$bin/cake-service"

ls -l "$bin"
