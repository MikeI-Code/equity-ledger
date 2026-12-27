#!/usr/bin/env bash
# Run on the server as root after first boot: installs the app as a systemd service,
# creates the portal database, and publishes the app to the tailnet only.
set -euo pipefail
APP=/opt/equity-ledger
REPO=${REPO:-https://github.com/MikeI-Code/equity-ledger.git}

# Code (the repo is private: deploy.sh copies a bundle instead when REPO is unreachable)
# Built files have a new name in every build. A page that was open before an update still asks for the old names, so the
# old files are kept for 30 days; a file that is part of this build is never removed.
if [ -d /tmp/equity-ledger-src ]; then
  rsync -a --delete --exclude .git --filter='P /app/dist/assets/*' /tmp/equity-ledger-src/ "$APP/src/"
  find "$APP/src/app/dist/assets" -maxdepth 1 -type f -mtime +30 -printf '%f\0' | while IFS= read -r -d '' f; do
    [ -e "/tmp/equity-ledger-src/app/dist/assets/$f" ] || rm -f -- "$APP/src/app/dist/assets/$f"
  done
else git clone --depth 1 "$REPO" "$APP/src"; fi
cd "$APP/src/app"
npm ci --omit=dev --no-audit --no-fund

# Postgres for the holder portal, local socket only
sudo -u postgres psql -tc "select 1 from pg_roles where rolname='equity'" | grep -q 1 || sudo -u postgres createuser equity
sudo -u postgres psql -tc "select 1 from pg_database where datname='equity'" | grep -q 1 || sudo -u postgres createdb -O equity equity

# Secrets live in /etc/equity-ledger.env (root only); generated once, never printed
ENV=/etc/equity-ledger.env
if [ ! -f "$ENV" ]; then
  HOST=$(tailscale status --json | python3 -c "import sys,json;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
  umask 077
  cat > "$ENV" <<EOV
NODE_ENV=production
PORT=8080
DATABASE_URL=postgresql:///equity?host=/var/run/postgresql
PGSSLMODE=disable
PORTAL_ADMIN_TOKEN=$(openssl rand -hex 32)
APP_ORIGIN=https://$HOST
PORTAL_URL=https://$HOST
# Optional AI reading of uploaded documents through any OpenAI-compatible endpoint (DOCUMENT-AI.md); off until a model is set:
AI_EXTRACT_BASE_URL=
AI_EXTRACT_MODEL=
AI_EXTRACT_API_KEY=
# Fill these in once SignuDoc is deployed (see SIGNING.md):
SIGNUDOC_URL=
SIGNUDOC_API_KEY=
SIGNUDOC_WEBHOOK_SECRET=
EOV
fi
# Company data encryption key (ACCOUNTS.md). Added once if missing, never printed. Back it up separately:
# without it the encrypted company data cannot be read.
if ! grep -q '^DATA_ENCRYPTION_KEY=.\+' "$ENV"; then
  ( umask 077; sed -i '/^DATA_ENCRYPTION_KEY=/d' "$ENV"; printf 'DATA_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" >> "$ENV" )
fi
grep -q '^SIGNUP=' "$ENV" || echo 'SIGNUP=on' >> "$ENV"
chmod 600 "$ENV"
chown -R equity: "$APP"
# systemd reads the settings file, so that no secret is ever on a command line
systemd-run --quiet --wait --collect --pipe -p User=equity -p WorkingDirectory="$APP/src/app" \
  -p EnvironmentFile="$ENV" /usr/bin/node server/migrate.mjs

cat > /etc/systemd/system/equity-ledger.service <<'EOS'
[Unit]
Description=Equity Ledger
After=network-online.target postgresql.service
[Service]
User=equity
WorkingDirectory=/opt/equity-ledger/src/app
EnvironmentFile=/etc/equity-ledger.env
ExecStart=/usr/bin/node server/serve.mjs
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOS
systemctl daemon-reload
systemctl enable --now equity-ledger
systemctl restart equity-ledger

# Tailnet-only HTTPS (Tailscale certificate); never `tailscale funnel`
tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status

# E-signature: when SignuDoc is installed on this server and the app has no API key yet, connect them (creates the
# SignuDoc administrator, API key, embed origin and webhook, and fills in SIGNUDOC_* above). Needs ADMIN_EMAIL on the
# first run (ADMIN_EMAIL=you@example.com bash setup-app.sh); later runs use the login in /etc/signudoc-admin.cred.
if [ -f /etc/signudoc.env ] && ! grep -q '^SIGNUDOC_API_KEY=.\+' "$ENV"; then
  if [ -n "${ADMIN_EMAIL:-}" ] || [ -f /etc/signudoc-admin.cred ]; then
    node "$APP/src/app/server/connect-signudoc.mjs" ${ADMIN_EMAIL:+--admin-email "$ADMIN_EMAIL"} \
      || echo "connect-signudoc did not finish (see above). Fix it and run: node $APP/src/app/server/connect-signudoc.mjs --admin-email <email>"
  else
    echo "SignuDoc is installed but not connected. Run: cd $APP/src/app && npm run connect-signudoc -- --admin-email you@example.com"
  fi
fi
