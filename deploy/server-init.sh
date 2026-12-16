#!/bin/bash
# META 시험공부 — 한국 서버(네이버 클라우드 / AWS Lightsail 서울, Ubuntu) 첫 부팅 자동 설치
# 서버를 만들 때 Init Script(시작 스크립트)에 통째로 붙여넣습니다.
# 아래 SETUP_TOKEN만 바꿔서 쓰세요. 설치 기록: /var/log/meta-setup.log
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

# 데이터베이스
DBPASS=$(openssl rand -hex 16)
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create user meta with password '$DBPASS';"
sudo -u postgres psql -v ON_ERROR_STOP=1 -c "create database meta owner meta;"

# 앱
id meta >/dev/null 2>&1 || useradd --system --home "$APP" --shell /usr/sbin/nologin meta
# 저장소에 접근될 때까지 최대 3시간 다시 시도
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
Description=META 시험공부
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

# HTTPS 주소: 서버 IP로 <IP>.sslip.io 주소를 만들고, 부팅할 때마다 다시 맞춥니다.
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

# GitHub에 새 버전이 올라오면 5분 안에 자동 반영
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

# 매일 새벽 3시 30분 DB 백업 (30일 보관)
mkdir -p /var/backups/meta
cat > /etc/cron.d/meta-study <<'EOF'
*/5 * * * * root /usr/local/bin/meta-update >> /var/log/meta-update.log 2>&1
30 3 * * * root sudo -u postgres pg_dump meta | gzip > /var/backups/meta/meta-$(date +\%F).sql.gz && find /var/backups/meta -name 'meta-*.sql.gz' -mtime +30 -delete
EOF

systemctl daemon-reload
systemctl enable --now meta-study
systemctl enable caddy
systemctl restart caddy
echo "META 설치 완료: $(cat /etc/meta-study.url)"
