#!/usr/bin/env bash
# Builds web/ from the checked-out sources (cp-solver: the submodule's commit
# on main, build-web.sh --release) and copies it to a web server's
# document root: updates the submodules, prepares work/ (resetting it),
# builds web/pkg/, then mirrors web/ (without web/test/) into <dir>,
# deleting files there that web/ does not have. Uses sudo for the copy when
# <dir> is not writable. Then deploys the CakePB-CP service
# (scripts/deploy-cake.sh), which Certify uses; --web-only skips that.
#
# Usage: scripts/deploy.sh [--web-only] [<dir>]   (default: /var/www/html)
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cake=1
if [ "${1:-}" = --web-only ]; then
    cake=""
    shift
fi
dest="${1:-/var/www/html}"

# Before anything is built or copied: what the service needs is present.
[ -z "$cake" ] || "$root/scripts/deploy-cake.sh" --preflight

git -C "$root" submodule update --init
"$root/scripts/prepare.sh"
"$root/scripts/build-web.sh" --release

sudo=""
[ -w "$dest" ] || sudo="sudo"
$sudo rsync -a --delete --exclude test/ "$root/web/" "$dest/"
$sudo chmod -R a+rX "$dest"
echo "Deployed $root/web to $dest"

[ -z "$cake" ] || "$root/scripts/deploy-cake.sh"
