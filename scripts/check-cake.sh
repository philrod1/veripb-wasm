#!/usr/bin/env bash
# Checks a running CakePB-CP service from outside, with curl: directly
# (http://127.0.0.1:8090/) or through nginx (https://<site>/).
#   - GET api/cake/version answers JSON with the limits;
#   - encoding cake-service/tests/data/all_different.scp gives CakePB-CP's OPB;
#   - checking it with all_different.core.pbp verifies;
#   - a model that is not an s-expression is refused (400), and so is one
#     past the model limit (413);
#   - through nginx: GET on encode is refused (403 or 405) and other paths
#     under api/cake/ are not found (404);
#   - with --rate (through nginx): rapid requests are turned away with 429
#     and a JSON {error}. This uses up the address's allowance for a minute.
# Prints one line per check; exit status 1 if any fails.
#
# Usage: scripts/check-cake.sh <base-url> [--rate]
set -uo pipefail

base="${1:?usage: $0 <base-url> [--rate]}"
base="${base%/}/"
rate="${2:-}"
root="$(cd "$(dirname "$0")/.." && pwd)"
data="$root/cake-service/tests/data"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

failures=0
check() {
    if [ "$2" = 0 ]; then echo "ok   $1"; else echo "FAIL $1${3:+ ($3)}"; failures=$((failures + 1)); fi
}
# request <out-file> <curl args...>: prints the HTTP status.
request() {
    local out="$1"
    shift
    curl -sS -o "$out" -w '%{http_code}' "$@" 2> "$tmp/curl.err" || echo "000"
}

status="$(request "$tmp/version" "${base}api/cake/version")"
grep -q '"limits"' "$tmp/version" 2> /dev/null
check "version answers with the limits" $(( $? || ("$status" != 200) )) "HTTP $status"

status="$(request "$tmp/opb" --data-binary "@$data/all_different.scp" "${base}api/cake/encode")"
grep -q '@c\[d\]' "$tmp/opb" 2> /dev/null
check "encode gives CakePB-CP's OPB" $(( $? || ("$status" != 200) )) "HTTP $status: $(head -c 200 "$tmp/opb" 2> /dev/null)"

status="$(request "$tmp/check" -F "model=@$data/all_different.scp" -F "proof=@$data/all_different.core.pbp" "${base}api/cake/check")"
grep -q '"verdict":"s VERIFIED COMPLETE ENUMERATION OF 6 SOLUTIONS"' "$tmp/check" 2> /dev/null
check "check verifies the kernel proof" $(( $? || ("$status" != 200) )) "HTTP $status: $(head -c 200 "$tmp/check" 2> /dev/null)"

status="$(request "$tmp/bad" --data-binary "not a model" "${base}api/cake/encode")"
check "a model that is not an s-expression is refused" $(( "$status" != 400 )) "HTTP $status"

head -c $((2 * 1024 * 1024)) /dev/zero | tr '\0' ' ' > "$tmp/big.scp"
status="$(request "$tmp/big" --data-binary "@$tmp/big.scp" "${base}api/cake/encode")"
check "a model past the limit is refused" $(( "$status" != 413 )) "HTTP $status"

if [[ "$base" != http://127.0.0.1:8090/ && "$base" != http://localhost:8090/ ]]; then
    status="$(request "$tmp/get" "${base}api/cake/encode")"
    check "GET on encode is refused" $(( "$status" != 403 && "$status" != 405 )) "HTTP $status"
    status="$(request "$tmp/nope" "${base}api/cake/nope")"
    check "other api/cake/ paths are not found" $(( "$status" != 404 )) "HTTP $status"
fi

if [ "$rate" = --rate ]; then
    limited=""
    for _ in $(seq 1 20); do
        status="$(request "$tmp/rate" --data-binary "@$data/all_different.scp" "${base}api/cake/encode")"
        if [ "$status" = 429 ]; then limited=1; break; fi
    done
    grep -q '"error"' "$tmp/rate" 2> /dev/null
    check "rapid requests are turned away with 429 and JSON" $(( $? || ! ${limited:-0} )) "last HTTP $status"
fi

[ "$failures" = 0 ] && echo "all passed" || echo "$failures failed"
[ "$failures" = 0 ]
