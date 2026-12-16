#!/bin/bash
# META study app - first-boot installer for a Korean server (Naver Cloud / AWS Lightsail Seoul, Ubuntu)
# Paste the whole file into the server's Init Script. Change only SETUP_TOKEN. Log: /var/log/meta-setup.log
# (ASCII only: Naver Cloud init scripts reject non-English text)
SETUP_TOKEN="__SETUP_TOKEN__"
PFID="KA01PF261212065038018tb66EcZ1KVY"
TEMPLATE_ID="KA01TP261212070735348tDZd8TiSRr8"
REPO="https://github.com/sinsorss1-blip/meta-study-app.git"
APP=/opt/meta-study-app

exec > /var/log/meta-setup.log 2>&1
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
export HOME=/root

timedatectl set-timezone Asia/Seoul || true
if [ ! -f /swapfile ]; then fallocate -l 1G /swapfile; chmod 600 /swapfile; mkswap /swapfile; swapon /swapfile; echo '/swapfile none swap sw 0 0' >> /etc/fstab; fi

apt-get update
apt-get install -y ca-certificates curl gnupg git openssl postgresql debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
apt-get install -y nodejs
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --batch --yes --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' -o /etc/apt/sources.list.d/caddy-stable.list
apt-get update
apt-get install -y caddy

# database
DBPASS=$(openssl rand -hex 16)
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create user meta with password '$DBPASS';"
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create database meta owner meta;"

# app
id meta >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin meta
# retry until the repository is reachable (up to 3 hours)
for i in $(seq 1 360); do git clone --depth 1 "$REPO" "$APP" && break; rm -rf "$APP"; sleep 30; done
test -d "$APP/.git"
git config --global --add safe.directory "$APP"
cd "$APP" && npm ci --omit=dev
chown -R meta:meta "$APP"

cat > /etc/meta-study.env <<EOF
DATABASE_URL=postgres://meta:$DBPASS@127.0.0.1:5432/meta
PORT=3000
SETUP_TOKEN=$SETUP_TOKEN
DEFAULT_SOLAPI_PFID=$PFID
DEFAULT_SOLAPI_TEMPLATE_ID=$TEMPLATE_ID
EOF
chmod 600 /etc/meta-study.env

cat > /etc/systemd/system/meta-study.service <<EOF
[Unit]
Description=META study app
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=meta
WorkingDirectory=$APP
EnvironmentFile=/etc/meta-study.env
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# HTTPS host <ip-with-dashes>.sslip.io, recomputed on every boot
cat > /usr/local/bin/meta-caddyfile <<'EOF'
#!/bin/bash
IP=$(curl -fsS --max-time 10 https://checkip.amazonaws.com | tr -d '[:space:]')
HOST="${IP//./-}.sslip.io"
cat > /etc/caddy/Caddyfile <<CADDY
$HOST {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
CADDY
echo "https://$HOST" > /etc/meta-study.url
EOF
chmod 755 /usr/local/bin/meta-caddyfile
mkdir -p /etc/systemd/system/caddy.service.d
printf '[Service]\nExecStartPre=+/usr/local/bin/meta-caddyfile\n' > /etc/systemd/system/caddy.service.d/meta.conf

# pull new versions from GitHub every 5 minutes
cat > /usr/local/bin/meta-update <<EOF
#!/bin/bash
set -e
cd $APP
git fetch -q --depth 1 origin main
if [ "\$(git rev-parse HEAD)" != "\$(git rev-parse origin/main)" ]; then
  git reset -q --hard origin/main
  npm ci --omit=dev
  chown -R meta:meta $APP
  systemctl restart meta-study
  echo "\$(date) updated to \$(git rev-parse --short HEAD)"
fi
EOF
chmod 755 /usr/local/bin/meta-update

# daily DB backup at 03:30, keep 30 days
mkdir -p /var/backups/meta
cat > /etc/cron.d/meta-study <<'EOF'
*/5 * * * * root /usr/local/bin/meta-update >> /var/log/meta-update.log 2>&1
30 3 * * * root sudo -u postgres pg_dump meta | gzip > /var/backups/meta/meta-$(date +\%F).sql.gz && find /var/backups/meta -name 'meta-*.sql.gz' -mtime +30 -delete
EOF

systemctl daemon-reload
systemctl enable --now meta-study
systemctl enable caddy
systemctl restart caddy
echo "META install done: $(cat /etc/meta-study.url)"
