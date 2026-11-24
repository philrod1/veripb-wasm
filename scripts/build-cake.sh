#!/usr/bin/env bash
# Builds the CakePB-CP service's two programs into work/cake/bin/:
#   cake_pb_cp    CakePB-CP, statically linked, from CakePB's generated
#                 assembly (cp/cake_pb_cp.S on x86_64, cp/cake_pb_cp_arm8.S
#                 on aarch64) and basis_ffi.c, at the commit below. Only
#                 those files are fetched, into work/cakepb.
#   cake-service  the HTTP service (cake-service/).
#
# Usage: scripts/build-cake.sh
#   Needs git, a C compiler with static glibc (libc6-dev) and cargo.
set -euo pipefail

cakepb_url=https://gitlab.com/MIAOresearch/software/cakepb.git
cakepb_commit=438b8f835f369014578223e0dd6c674e86733682

root="$(cd "$(dirname "$0")/.." && pwd)"
src="$root/work/cakepb"
bin="$root/work/cake/bin"

case "$(uname -m)" in
    x86_64) asm=cp/cake_pb_cp.S ;;
    aarch64|arm64) asm=cp/cake_pb_cp_arm8.S ;;
    *) echo "no CakePB-CP assembly for $(uname -m)" >&2; exit 1 ;;
esac

[ -d "$src/.git" ] || git init -q "$src"
if [ "$(git -C "$src" rev-parse -q --verify HEAD 2> /dev/null)" != "$cakepb_commit" ] || [ ! -f "$src/$asm" ]; then
    git -C "$src" sparse-checkout set --no-cone /basis_ffi.c "/$asm"
    git -C "$src" fetch -q --depth 1 --filter=blob:none --no-tags "$cakepb_url" "$cakepb_commit"
    git -C "$src" checkout -q --force --detach FETCH_HEAD
fi
echo "== CakePB @ ${cakepb_commit:0:7} ($asm)"

mkdir -p "$bin"
"${CC:-cc}" -static -O2 -o "$bin/cake_pb_cp" "$src/basis_ffi.c" "$src/$asm"

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/veripb-wasm-target}"
(cd "$root/cake-service" && CAKEPB_COMMIT="$cakepb_commit" cargo build --release --locked)
cp "$CARGO_TARGET_DIR/release/cake-service" "$bin/cake-service"

ls -l "$bin"
