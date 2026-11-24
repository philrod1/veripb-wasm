#!/usr/bin/env bash
# Builds everything and serves the page with the CakePB-CP service, for local
# testing (Linux or macOS):
#   1. initialises submodules that are not yet checked out;
#   2. prepares the work/ trees that are not yet prepared (prepare.sh; trees
#      already prepared are left as they are);
#   3. builds web/pkg/ (build-web.sh: cp-solver's dev branch, or with
#      --release the submodule's commit on main);
#   4. builds cake_pb_cp and cake-service (build-cake.sh);
#   5. runs cake-service, serving web/ and /api/cake/ at
#      http://<address>:<port>/ until Ctrl-C. cake_pb_cp runs in bubblewrap
#      where bubblewrap works, otherwise directly (--no-sandbox).
#
# Usage: scripts/run-local.sh [--release] [--no-build] [port] [address]
#   (default: 8000 127.0.0.1). --no-build skips steps 1-4.
set -euo pipefail

release=""
build=1
positional=()
for arg in "$@"; do
    case "$arg" in
        --release) release=--release ;;
        --no-build) build="" ;;
        -*) echo "usage: $0 [--release] [--no-build] [port] [address]" >&2; exit 1 ;;
        *) positional+=("$arg") ;;
    esac
done
port="${positional[0]:-8000}"
address="${positional[1]:-127.0.0.1}"

root="$(cd "$(dirname "$0")/.." && pwd)"
bin="$root/work/cake/bin"
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$HOME/.cache/veripb-wasm-target}"
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0='*'

if [ -n "$build" ]; then
    missing=($(git -C "$root" submodule status | sed -n 's/^-[0-9a-f]* \([^ ]*\).*/\1/p'))
    [ ${#missing[@]} -eq 0 ] || git -C "$root" submodule update --init "${missing[@]}"

    unprepared=()
    for name in veripb veripb-repl veripb-repl-tui crossterm; do
        work="$root/work/$name"
        if [ -d "$work/.git/rebase-apply" ]; then
            echo "work/$name has a git am in progress: finish it (see scripts/prepare.sh)" >&2
            exit 1
        fi
        git -C "$work" rev-parse -q --verify patch-base > /dev/null 2>&1 || unprepared+=("$name")
    done
    [ ${#unprepared[@]} -eq 0 ] || "$root/scripts/prepare.sh" "${unprepared[@]}"

    "$root/scripts/build-web.sh" $release
    "$root/scripts/build-cake.sh"
fi

for program in cake_pb_cp cake-service; do
    [ -x "$bin/$program" ] || { echo "work/cake/bin/$program is missing: run without --no-build" >&2; exit 1; }
done
[ -f "$root/web/pkg/cps.wasm" ] || { echo "web/pkg/ is missing: run without --no-build" >&2; exit 1; }

sandbox=--no-sandbox
if [ "$(uname -s)" = Linux ] && command -v bwrap > /dev/null \
    && bwrap --unshare-all --die-with-parent --ro-bind / / true 2> /dev/null; then
    sandbox=""
else
    echo "bubblewrap is unavailable here: cake_pb_cp runs unsandboxed" >&2
fi

echo "== http://$address:$port/ (Ctrl-C stops)"
exec "$bin/cake-service" --cake "$bin/cake_pb_cp" $sandbox --web "$root/web" --listen "$address:$port"
