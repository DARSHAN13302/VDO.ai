#!/usr/bin/env bash
set -Eeuo pipefail

log() { printf '\n[ VDO.ai OCI ] %s\n' "$*"; }
fail() { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

[[ "$(id -u)" -eq 0 ]] || fail "Run with sudo: sudo ./scripts/oracle/install-worker.sh"
[[ -r /etc/os-release ]] || fail "Cannot identify the operating system."
# shellcheck disable=SC1091
. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] || fail "Use Ubuntu 24.04 LTS."
[[ "$(dpkg --print-architecture)" == "arm64" ]] || fail "This release is built for OCI Ampere ARM64."

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
DEPLOY_DIR="/opt/vdoai-worker"

read -r -p "Worker DNS name (recommended: <VM_PUBLIC_IP>.sslip.io): " WORKER_DOMAIN
[[ "$WORKER_DOMAIN" =~ ^[A-Za-z0-9.-]+$ && "$WORKER_DOMAIN" == *.* ]] || fail "Enter a valid DNS hostname."
[[ "$WORKER_DOMAIN" != .* && "$WORKER_DOMAIN" != *. ]] || fail "The DNS hostname cannot start or end with a dot."

read -r -p "Your trusted SSH source IPv4 CIDR (for example 198.51.100.25/32): " SSH_ADMIN_CIDR
python3 - "$SSH_ADMIN_CIDR" <<'PY'
import ipaddress
import sys
try:
    network = ipaddress.ip_network(sys.argv[1], strict=False)
    if network.version != 4:
        raise ValueError("IPv4 only")
except ValueError as exc:
    raise SystemExit(f"Invalid SSH source CIDR: {exc}")
PY

read -r -p "Paste the signed GHCR ARM64 image digest (ghcr.io/...@sha256:...): " VDOAI_WORKER_IMAGE
[[ "$VDOAI_WORKER_IMAGE" =~ ^ghcr\.io/darshan13302/vdoai-media-forensics@sha256:[a-f0-9]{64}$ ]] || fail "Use the exact immutable GHCR image digest from the successful release summary."

read -r -s -p "Enter the same 32+ character worker secret you will bind as MEDIA_WORKER_SHARED_SECRET in AppDeploy: " VDOAI_WORKER_SHARED_SECRET
printf '\n'
[[ "${#VDOAI_WORKER_SHARED_SECRET}" -ge 32 ]] || fail "The shared secret must contain at least 32 characters."
[[ "$VDOAI_WORKER_SHARED_SECRET" != *$'\n'* && "$VDOAI_WORKER_SHARED_SECRET" != *$'\r'* ]] || fail "The shared secret cannot contain a newline."

log "Installing OS updates and security tooling."
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get upgrade -y
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  ca-certificates curl gnupg openssl ufw fail2ban unattended-upgrades

log "Installing Docker Engine from its official Ubuntu repository."
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
ARCH="$(dpkg --print-architecture)"
CODENAME="${UBUNTU_CODENAME:-$VERSION_CODENAME}"
printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
  "$ARCH" "$CODENAME" > /etc/apt/sources.list.d/docker.list

log "Installing Caddy from its official stable package repository."
install -m 0755 -d /usr/share/keyrings
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
  | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
chmod 0644 /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
  -o /etc/apt/sources.list.d/caddy-stable.list
chmod 0644 /etc/apt/sources.list.d/caddy-stable.list

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin caddy
systemctl enable --now docker caddy fail2ban apt-daily.timer apt-daily-upgrade.timer

log "Hardening SSH; key-based access remains enabled."
cat > /etc/ssh/sshd_config.d/60-vdoai-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowAgentForwarding no
X11Forwarding no
AllowTcpForwarding no
MaxAuthTries 3
LoginGraceTime 30
EOF
sshd -t
systemctl reload ssh

cat > /etc/fail2ban/jail.d/vdoai-sshd.local <<'EOF'
[sshd]
enabled = true
backend = systemd
findtime = 10m
maxretry = 5
bantime = 1h
EOF
systemctl restart fail2ban

log "Applying host firewall rules. OCI network security rules must match these rules."
ufw default deny incoming
ufw default allow outgoing
ufw allow from "$SSH_ADMIN_CIDR" to any port 22 proto tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

log "Installing the worker deployment files and protected environment."
install -d -o root -g root -m 0700 "$DEPLOY_DIR" "$DEPLOY_DIR/data"
install -m 0644 "$REPO_ROOT/infra/oracle-cloud/worker.compose.yaml" "$DEPLOY_DIR/worker.compose.yaml"
umask 077
{
  printf 'VDOAI_WORKER_IMAGE=%s\n' "$VDOAI_WORKER_IMAGE"
  printf 'VDOAI_WORKER_SHARED_SECRET=%s\n' "$VDOAI_WORKER_SHARED_SECRET"
} > "$DEPLOY_DIR/.env"
chmod 0600 "$DEPLOY_DIR/.env"
unset VDOAI_WORKER_SHARED_SECRET

cat > /etc/caddy/Caddyfile <<EOF
$WORKER_DOMAIN {
    encode zstd gzip
    header {
        Strict-Transport-Security "max-age=31536000"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
    }
    reverse_proxy 127.0.0.1:8080
}
EOF
chmod 0644 /etc/caddy/Caddyfile
caddy fmt --overwrite /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy

log "Pulling the immutable worker image and starting one worker replica."
cd "$DEPLOY_DIR"
docker compose --env-file .env -f worker.compose.yaml pull
docker compose --env-file .env -f worker.compose.yaml up -d --remove-orphans

log "Deployment started. Verify HTTPS after DNS resolves and Caddy obtains its certificate:"
printf '  curl -fsS https://%s/healthz\n' "$WORKER_DOMAIN"
printf '  curl -fsS https://%s/readyz\n' "$WORKER_DOMAIN"
printf '\nThe worker secret was not printed. AppDeploy must receive the exact same secret through its secure secret-entry form.\n'
printf 'Worker service directory: %s\n' "$DEPLOY_DIR"
