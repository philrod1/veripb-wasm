#!/usr/bin/env bash
# Builds and installs the CakePB-CP service on a web server (nginx, systemd):
#   1. scripts/build-cake.sh (as the calling user).
#   2. Installs cake_pb_cp, cake-service and a copy of bubblewrap into
#      /opt/cake-service/bin/. Where AppArmor restricts unprivileged user
#      namespaces, installs and loads cake-service/apparmor/cake-service-bwrap,
#      which lets only that copy of bubblewrap create them.
#   3. Checks that cake_pb_cp runs in the sandbox (cake-service --self-test).
#   4. Installs and (re)starts the systemd unit cake-service.service, which
#      listens on 127.0.0.1:8090, and checks /api/cake/version.
#   5. Installs the nginx rate-limit zones (/etc/nginx/conf.d/cake-service.conf)
#      and the /api/cake/ location (/etc/nginx/snippets/cake-service.conf).
#      If a site already includes snippets/cake-service.conf, tests and
#      reloads nginx; otherwise says where to include it.
# Uses sudo for steps 2-5.
#
# Usage: scripts/deploy-cake.sh
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
bin="$root/work/cake/bin"
opt=/opt/cake-service/bin

bwrap="$(command -v bwrap || true)"
if [ -z "$bwrap" ]; then
    echo "bubblewrap is not installed: sudo apt install bubblewrap" >&2
    exit 1
fi

"$root/scripts/build-cake.sh"

sudo install -d -m 755 "$opt"
sudo install -m 755 "$bin/cake_pb_cp" "$bin/cake-service" "$opt/"
sudo install -m 755 "$bwrap" "$opt/bwrap"

restricted="$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2> /dev/null || echo 0)"
if [ "$restricted" = 1 ]; then
    echo "== AppArmor restricts user namespaces: allowing $opt/bwrap"
    sudo install -m 644 "$root/cake-service/apparmor/cake-service-bwrap" /etc/apparmor.d/cake-service-bwrap
    sudo apparmor_parser -r /etc/apparmor.d/cake-service-bwrap
fi

echo "== Sandbox self-test"
if ! "$opt/cake-service" --cake "$opt/cake_pb_cp" --bwrap "$opt/bwrap" --self-test; then
    echo "cake_pb_cp did not run in the sandbox; the service was not (re)started." >&2
    exit 1
fi

unit=/etc/systemd/system/cake-service.service
sed "s|--cake $opt/cake_pb_cp|& --bwrap $opt/bwrap|" "$root/cake-service/cake-service.service" \
    | sudo tee "$unit" > /dev/null
sudo systemctl daemon-reload
sudo systemctl enable -q cake-service
sudo systemctl restart cake-service
for _ in 1 2 3 4 5 6 7 8 9 10; do
    curl -fsS http://127.0.0.1:8090/api/cake/version > /dev/null 2>&1 && break
    sleep 1
done
if ! curl -fsS http://127.0.0.1:8090/api/cake/version; then
    echo "cake-service is not answering: journalctl -u cake-service" >&2
    exit 1
fi
echo

sudo install -m 644 "$root/cake-service/nginx/cake-service-zones.conf" /etc/nginx/conf.d/cake-service.conf
sudo install -d -m 755 /etc/nginx/snippets
sudo install -m 644 "$root/cake-service/nginx/cake-service-location.conf" /etc/nginx/snippets/cake-service.conf
if sudo grep -rqs 'snippets/cake-service.conf' /etc/nginx/sites-enabled /etc/nginx/nginx.conf; then
    sudo nginx -t
    sudo systemctl reload nginx
    echo "Deployed: /api/cake/ is proxied to cake-service."
else
    echo "Deployed cake-service. To serve it, add this line to the nginx server block"
    echo "that serves the page, then run: sudo nginx -t && sudo systemctl reload nginx"
    echo "    include snippets/cake-service.conf;"
fi
