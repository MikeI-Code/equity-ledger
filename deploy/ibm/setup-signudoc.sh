#!/usr/bin/env bash
# Run on the server as root. Installs SignuDoc (the version pinned by the repo's submodule)
# next to Equity Ledger: its own Postgres database, files on local disk, a systemd service on
# 127.0.0.1:3000, a daily cleanup timer, and a second Tailscale identity (signudoc-sao2) that
# publishes it to the tailnet only on 443. Secrets are generated once into /etc/signudoc.env
# (root only) and never printed.
#   SIGNUDOC_REF=<commit>   (required: the submodule commit)
# For signers outside the tailnet and for email, run setup-sign-edge.sh afterwards (SIGNING.md, "Signing from outside").
# A rerun of this script keeps the env file, so what that one changed stays. After deploying new app code, run
# setup-sign-edge.sh again: its service runs its own copy of it.
set -euo pipefail
: "${SIGNUDOC_REF:?set SIGNUDOC_REF to the submodule commit}"
DIR=/opt/signudoc
TSNAME=signudoc-sao2
TSDIR=/var/lib/tailscale-signudoc
TSSOCK=/run/tailscale-signudoc/tailscaled.sock
ENV=/etc/signudoc.env
TAILNET=$(tailscale status --json | python3 -c "import sys,json;print(json.load(sys.stdin)['MagicDNSSuffix'])")
URL="https://$TSNAME.$TAILNET"

id signudoc >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin signudoc
mkdir -p "$DIR" /var/lib/signudoc/storage
if [ ! -d "$DIR/app/.git" ]; then git clone https://github.com/NYLLON-SOFTWARE/signudoc "$DIR/app"; fi
git -C "$DIR/app" fetch -q origin && git -C "$DIR/app" checkout -q "$SIGNUDOC_REF"

# Database: its own role and password, TCP on localhost only
if [ ! -f "$ENV" ]; then
  umask 077
  DBPW=$(openssl rand -hex 24)
  sudo -u postgres psql -tc "select 1 from pg_roles where rolname='signudoc'" | grep -q 1 || sudo -u postgres createuser signudoc
  # through standard input: a command line can be read by every user of the server
  printf "alter role signudoc login password '%s';\n" "$DBPW" | sudo -u postgres psql -q -v ON_ERROR_STOP=1
  sudo -u postgres psql -tc "select 1 from pg_database where datname='signudoc'" | grep -q 1 || sudo -u postgres createdb -O signudoc signudoc
  cat > "$ENV" <<EOV
NODE_ENV=production
NEXT_TELEMETRY_DISABLED=1
PORT=3000
HOSTNAME=127.0.0.1
APP_URL=$URL
DATABASE_URL=postgres://signudoc:$DBPW@127.0.0.1:5432/signudoc
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
STRICT_SECRETS=1
CRON_SECRET=$(openssl rand -hex 32)
SETUP_TOKEN=$(openssl rand -hex 16)
STORAGE_DRIVER=local
STORAGE_LOCAL_DIR=/var/lib/signudoc/storage
# tailscale serve is the only proxy and connects from localhost
CLIENT_IP_HEADER=x-forwarded-for
TRUSTED_PROXIES=127.0.0.1
# Webhooks go to the app at its tailnet address, which SignuDoc would otherwise refuse as private
WEBHOOK_ALLOW_PRIVATE_URLS=1
# Email: setup-sign-edge.sh fills this in (sending through Amazon SES), or add your own Resend key
RESEND_API_KEY=
EOV
fi
chown -R signudoc: "$DIR" /var/lib/signudoc

# Build (as the service user, with the env so Next sees production settings)
cd "$DIR/app"
set -a; . "$ENV"; set +a   # read as root (the file is root-only), then pass to the build user
sudo -E -u signudoc env HOME="$DIR" npm_config_cache="$DIR/.npm" bash -c "npm ci --include=dev --no-audit --no-fund && npm run build && npm run db:migrate"

cat > /etc/systemd/system/signudoc.service <<EOS
[Unit]
Description=SignuDoc
After=network-online.target postgresql.service
[Service]
User=signudoc
WorkingDirectory=$DIR/app
EnvironmentFile=$ENV
ExecStart=/usr/bin/npx next start -H 127.0.0.1 -p 3000
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/var/lib/signudoc $DIR/app/.next $DIR/app/.data
ProtectHome=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
EOS
mkdir -p "$DIR/app/.data" && chown signudoc: "$DIR/app/.data"

# Daily cleanup and webhook retries (what Vercel's cron does)
cat > /etc/systemd/system/signudoc-cron.service <<EOS
[Unit]
Description=SignuDoc daily jobs
[Service]
Type=oneshot
EnvironmentFile=$ENV
ExecStart=/bin/sh -c 'for p in retention webhooks; do curl -fsS -H "Authorization: Bearer \$CRON_SECRET" http://127.0.0.1:3000/api/internal/\$p >/dev/null || true; done'
EOS
cat > /etc/systemd/system/signudoc-cron.timer <<'EOS'
[Unit]
Description=SignuDoc daily jobs
[Timer]
OnCalendar=*-*-* 03:17:00
Persistent=true
[Install]
WantedBy=timers.target
EOS

# Second Tailscale identity for SignuDoc's own address (userspace networking, own state)
mkdir -p "$TSDIR" "$(dirname $TSSOCK)"
cat > /etc/systemd/system/tailscaled-signudoc.service <<EOS
[Unit]
Description=Tailscale identity for SignuDoc ($TSNAME)
After=network-online.target
[Service]
RuntimeDirectory=tailscale-signudoc
ExecStart=/usr/sbin/tailscaled --tun=userspace-networking --statedir=$TSDIR --socket=$TSSOCK --port=41642
Restart=on-failure
[Install]
WantedBy=multi-user.target
EOS

systemctl daemon-reload
systemctl enable --now signudoc signudoc-cron.timer tailscaled-signudoc
systemctl restart signudoc
echo "signudoc service: $(systemctl is-active signudoc)"
echo "SignuDoc will be at $URL once $TSNAME joins the tailnet."

# Connect Equity Ledger to it, with no clicks in SignuDoc's own screens: creates the administrator (login kept in
# /etc/signudoc-admin.cred, root only), the API key, the embed origin and the webhook, and writes them into the app env.
#   ADMIN_EMAIL=you@example.com SIGNUDOC_REF=<commit> bash setup-signudoc.sh
# Needs the app installed (setup-app.sh); if it is not yet, setup-app.sh does this step later. Safe to run again.
CONNECT=/opt/equity-ledger/src/app/server/connect-signudoc.mjs
if [ -n "${ADMIN_EMAIL:-}" ]; then
  if [ -f "$CONNECT" ] && [ -f /etc/equity-ledger.env ]; then
    node "$CONNECT" --signudoc-env "$ENV" --app-env /etc/equity-ledger.env --admin-email "$ADMIN_EMAIL" \
      || echo "connect-signudoc did not finish (see above). Fix it and run: node $CONNECT --admin-email $ADMIN_EMAIL"
  else
    echo "ADMIN_EMAIL is set, but the app is not installed yet. Run setup-app.sh (ADMIN_EMAIL=$ADMIN_EMAIL) and it will connect SignuDoc."
  fi
fi
