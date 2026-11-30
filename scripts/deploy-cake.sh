#!/usr/bin/env bash
# Builds and installs the CakePB-CP service on a web server (Debian 13 or
# similar, with nginx and systemd):
#   1. Checks what it needs (--preflight stops here): bubblewrap 0.8 or
#      later, a C compiler with static glibc, cargo, git, curl and nginx,
#      and unprivileged user namespaces.
#   2. scripts/build-cake.sh (as the calling user; one cargo job on a host
#      with less than 2 GiB of memory).
#   3. Installs cake_pb_cp, cake-service and a copy of bubblewrap into
#      /opt/cake-service/bin/, and the service's options into
#      /etc/cake-service/options if that file is absent (from
#      cake-service/options.default). Where AppArmor restricts unprivileged
#      user namespaces, installs and loads cake-service/apparmor/cake-service-bwrap,
#      which lets only that copy of bubblewrap create them.
#   4. Checks that cake_pb_cp runs in the sandbox (cake-service --self-test).
#   5. Creates the system user cake-service if absent, installs and
#      (re)starts the systemd unit cake-service.service, which listens on
#      127.0.0.1:8090 as that user, and runs scripts/check-cake.sh against it.
#   6. Installs the nginx rate-limit zones (/etc/nginx/conf.d/cake-service.conf)
#      and the /api/cake/ locations (/etc/nginx/snippets/cake-service.conf),
#      with body limits from the service's model and proof limits. If a site
#      already includes snippets/cake-service.conf, tests and reloads nginx;
#      otherwise says where to include it.
# Uses sudo for steps 3-6.
#
# Usage: scripts/deploy-cake.sh [--preflight]
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
bin="$root/work/cake/bin"
opt=/opt/cake-service/bin
options=/etc/cake-service/options

# Step 1: everything missing, with what to run, then exit 1 if anything is.
preflight() {
    local problems=()
    local tool
    for tool in "bwrap:bubblewrap" "cc:build-essential" "git:git" "curl:curl" "nginx:nginx"; do
        command -v "${tool%%:*}" > /dev/null || problems+=("no ${tool%%:*}: sudo apt install ${tool#*:}")
    done
    command -v cargo > /dev/null || problems+=("no cargo: install Rust from https://rustup.rs")
    if command -v cc > /dev/null && [ ! -f "$("${CC:-cc}" -print-file-name=libc.a)" ]; then
        problems+=("no static glibc (libc.a): sudo apt install libc6-dev")
    fi
    if command -v bwrap > /dev/null; then
        local version
        version="$(bwrap --version | awk '{print $2}')"
        if [ "$(printf '%s\n' 0.8.0 "$version" | sort -V | head -1)" != 0.8.0 ]; then
            problems+=("bubblewrap $version is older than 0.8 (needed for --disable-userns)")
        fi
    fi
    if [ "$(sysctl -n kernel.unprivileged_userns_clone 2> /dev/null || echo 1)" = 0 ]; then
        problems+=("unprivileged user namespaces are off: sudo sysctl -w kernel.unprivileged_userns_clone=1, and set it in /etc/sysctl.d/ to keep it")
    fi
    if [ "$(cat /proc/sys/user/max_user_namespaces 2> /dev/null || echo 1)" = 0 ]; then
        problems+=("user.max_user_namespaces is 0: sudo sysctl -w user.max_user_namespaces=1024, and set it in /etc/sysctl.d/ to keep it")
    fi
    if [ ${#problems[@]} -gt 0 ]; then
        printf 'deploy-cake.sh: %s\n' "${problems[@]}" >&2
        return 1
    fi
    echo "== Preflight: all present"
}

preflight
[ "${1:-}" = --preflight ] && exit 0

# Step 2.
[ -f "$root/upstream/cp-solver/lib/cake_pb_cp.S" ] || git -C "$root" submodule update --init upstream/cp-solver
if [ "$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)" -lt $((2 * 1024 * 1024)) ]; then
    export CARGO_BUILD_JOBS=1
fi
"$root/scripts/build-cake.sh"

# Step 3.
sudo install -d -m 755 "$opt"
sudo install -m 755 "$bin/cake_pb_cp" "$bin/cake-service" "$opt/"
sudo install -m 755 "$(command -v bwrap)" "$opt/bwrap"
sudo install -d -m 755 "$(dirname "$options")"
if [ ! -e "$options" ]; then
    sudo install -m 644 "$root/cake-service/options.default" "$options"
    echo "== Installed $options (edit it to tune the service)"
fi
# shellcheck disable=SC1090  # the options file is installed above
service_options="$(. "$options"; echo "${CAKE_SERVICE_OPTIONS:-}")"

restricted="$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2> /dev/null || echo 0)"
if [ "$restricted" = 1 ]; then
    echo "== AppArmor restricts user namespaces: allowing $opt/bwrap"
    sudo install -m 644 "$root/cake-service/apparmor/cake-service-bwrap" /etc/apparmor.d/cake-service-bwrap
    sudo apparmor_parser -r /etc/apparmor.d/cake-service-bwrap
fi

# Step 4.
echo "== Sandbox self-test"
# shellcheck disable=SC2086  # the options are a word list
if ! "$opt/cake-service" --cake "$opt/cake_pb_cp" --bwrap "$opt/bwrap" $service_options --self-test; then
    echo "cake_pb_cp did not run in the sandbox; the service was not (re)started." >&2
    exit 1
fi

# Step 5: the service's own unprivileged user, with no home and no shell.
if ! id cake-service > /dev/null 2>&1; then
    sudo useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin cake-service
fi
unit=/etc/systemd/system/cake-service.service
sed "s|--cake $opt/cake_pb_cp|& --bwrap $opt/bwrap|" "$root/cake-service/cake-service.service" \
    | sudo tee "$unit" > /dev/null
sudo systemctl daemon-reload
sudo systemctl enable -q cake-service
sudo systemctl restart cake-service
for _ in $(seq 1 20); do
    curl -fsS http://127.0.0.1:8090/api/cake/version > /dev/null 2>&1 && break
    sleep 1
done
echo "== Checking the service"
if ! "$root/scripts/check-cake.sh" http://127.0.0.1:8090/; then
    echo "cake-service does not work as it should: journalctl -u cake-service" >&2
    exit 1
fi

# Step 6: nginx's body limits follow the service's (MiB; main.rs's defaults).
limit() {
    local value
    value="$(sed -n "s/.*--$1 \([0-9][0-9]*\).*/\1/p" <<< " $service_options ")"
    echo "${value:-$2}"
}
model_mib="$(limit model-limit 1)"
proof_mib="$(limit proof-limit 32)"
sudo install -m 644 "$root/cake-service/nginx/cake-service-zones.conf" /etc/nginx/conf.d/cake-service.conf
sudo install -d -m 755 /etc/nginx/snippets
sed -e "s/@MODEL_BODY@/${model_mib}m/" -e "s/@CHECK_BODY@/$((model_mib + proof_mib + 1))m/" \
    "$root/cake-service/nginx/cake-service-location.conf" | sudo tee /etc/nginx/snippets/cake-service.conf > /dev/null
if sudo grep -rqs 'snippets/cake-service.conf' /etc/nginx/sites-enabled /etc/nginx/conf.d /etc/nginx/nginx.conf; then
    sudo nginx -t
    sudo systemctl reload nginx
    echo "Deployed: /api/cake/ is proxied to cake-service. Check it from outside with:"
    echo "    scripts/check-cake.sh https://<site>/ --rate"
else
    echo "Deployed cake-service. To serve it, add this line to the nginx server block"
    echo "that serves the page, then run: sudo nginx -t && sudo systemctl reload nginx"
    echo "    include snippets/cake-service.conf;"
fi
