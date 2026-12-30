#!/usr/bin/env bash
# Run on the server as root, after setup-signudoc.sh and setup-app.sh. Lets people outside sign and lets SignuDoc send
# email: installs the signudoc-edge service (app/server/sign-edge.mjs: the public signing pages on 127.0.0.1:3010 and a
# mail relay to Amazon SES on 127.0.0.1:3011) and points SignuDoc at them. See SIGNING.md, "Signing from outside".
#   PUBLIC_SIGN_URL=https://sign.example.com   (required: the public address the Cloudflare Tunnel will serve)
#   EDGE_EMAIL_FROM=sign@example.com           (default: the address already used, else EMAIL_FROM of the app)
#   EDGE_SEAL_HELP_URL=https://example.com/seal (optional: see SIGNING.md; default: the address already used)
# The service runs its own root-owned copy of those files in /opt/signudoc-edge (its user cannot read the app's folder),
# so run this again after deploying new app code. The SES settings are copied from /etc/equity-ledger.env without being printed. Safe to run again. It does not touch
# Cloudflare: add the tunnel's public hostname (to http://127.0.0.1:3010) BEFORE running this, or new signing links lead
# nowhere until you do.
set -euo pipefail
SENV=${SIGNUDOC_ENV:-/etc/signudoc.env}
AENV=${APP_ENV:-/etc/equity-ledger.env}
ENV=${EDGE_ENV:-/etc/signudoc-edge.env}
APP=${APP_DIR:-/opt/equity-ledger/src/app}
DEST=${EDGE_DIR:-/opt/signudoc-edge}
FILES="server/sign-edge.mjs server/public-sign.mjs server/mail-relay.mjs api/_lib/email.js"
UNIT=${UNIT_DIR:-/etc/systemd/system}/signudoc-edge.service
BACKUP=$SENV.before-sign-edge
CRED=${SIGNUDOC_CRED:-/etc/signudoc-admin.cred}
SVC=signedge
die() { echo "setup-sign-edge: $*" >&2; exit 1; }

# the last value of a KEY= line, without quotes; empty when there is none
get() { [ -f "$1" ] || return 0; sed -n "s/^$2=//p" "$1" | tail -n 1 | sed -e 's/\r$//' -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"; }
# sets KEY=value in place; the value goes through the environment, never a command line
set_kv() {
  local tmp; tmp=$(mktemp "$1.XXXXXX")
  V="$3" awk -v k="$2" 'index($0, k "=") == 1 { if (!d) print k "=" ENVIRON["V"]; d = 1; next } { print } END { if (!d) print k "=" ENVIRON["V"] }' "$1" > "$tmp"
  chmod 600 "$tmp"; chown --reference="$1" "$tmp"; mv "$tmp" "$1"
}
wait_for() { for _ in $(seq 1 60); do curl -s -o /dev/null --max-time 2 "$@" && return 0; sleep 1; done; return 1; }
# what connect-signudoc would write, for when it cannot run: without it the app frames the internal address, and signing
# on screen stops. Nothing to do when the app is not connected to SignuDoc.
app_addresses() {
  [ -n "$(get "$AENV" SIGNUDOC_URL)" ] || return 0
  set_kv "$AENV" SIGNUDOC_URL "${INTERNAL%/}"
  set_kv "$AENV" SIGNUDOC_PUBLIC_URL "$PUBLIC"
  systemctl restart equity-ledger || echo "warning: equity-ledger did not restart; see journalctl -u equity-ledger."
}

# ---- check everything before changing anything ----
[ -f "$SENV" ] || die "$SENV is missing; run setup-signudoc.sh first."
[ -f "$AENV" ] || die "$AENV is missing; run setup-app.sh first."
for f in $FILES; do [ -f "$APP/$f" ] || die "$APP/$f is missing; deploy the current app first."; done
# an older app would frame signing at the internal address once SignuDoc's two addresses differ
for f in api/_lib/bridge.js server/public-portal.mjs; do
  grep -qs SIGNUDOC_PUBLIC_URL "$APP/$f" || die "$APP/$f does not read SIGNUDOC_PUBLIC_URL; deploy the current app first."
done
: "${PUBLIC_SIGN_URL:?set PUBLIC_SIGN_URL to the public address of the signing pages, for example https://sign.example.com}"
PUBLIC=${PUBLIC_SIGN_URL%/}
[[ $PUBLIC =~ ^https://[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "PUBLIC_SIGN_URL must be https://<host name> in lower case, with no path or port."
# new signing links use this address at once, so the tunnel's host name has to exist first
getent ahosts "${PUBLIC#https://}" >/dev/null || [ "${SKIP_DNS_CHECK:-}" = 1 ] || die "${PUBLIC#https://} does not resolve. First add the tunnel's public hostname (service http://127.0.0.1:3010), then run this again (SKIP_DNS_CHECK=1 to go on regardless)."
# the internal address is what SignuDoc used before; on a rerun it is already in BETTER_AUTH_URL
INTERNAL=$(get "$SENV" BETTER_AUTH_URL); [ -n "$INTERNAL" ] || INTERNAL=$(get "$SENV" APP_URL)
[ -n "$INTERNAL" ] || die "APP_URL is not set in $SENV."
[ "${INTERNAL%/}" != "$PUBLIC" ] || die "SignuDoc's internal address is the public one; set BETTER_AUTH_URL in $SENV to the address administrators use, then run again."
[ "$(get "$SENV" EMAIL_DRIVER)" != capture ] || die "remove EMAIL_DRIVER=capture from $SENV; it drops every email."
SAFE='^[^[:space:]"'\''\\$`]+$'
FROM=${EDGE_EMAIL_FROM:-$(get "$ENV" EDGE_EMAIL_FROM)}; [ -n "$FROM" ] || FROM=$(get "$AENV" EMAIL_FROM)
[[ $FROM =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || die "set EDGE_EMAIL_FROM (or EMAIL_FROM in $AENV) to a bare sender address that SES may send from."
HELP=${EDGE_SEAL_HELP_URL:-$(get "$ENV" EDGE_SEAL_HELP_URL)}
[ -z "$HELP" ] || [[ $HELP =~ ^https:// && $HELP =~ $SAFE ]] || die "EDGE_SEAL_HELP_URL must be an https address."
declare -A SES
for k in SES_REGION SES_ACCESS_KEY_ID SES_SECRET_ACCESS_KEY; do
  SES[$k]=$(get "$AENV" $k); [[ ${SES[$k]} =~ $SAFE ]] || die "$k is missing from $AENV (or holds spaces or quotes)."
done
# one relay key, made once; SignuDoc sends it as its Resend key
KEY=$(get "$ENV" RESEND_API_KEY); [ -n "$KEY" ] || KEY=re_edge_$(openssl rand -hex 32)

# ---- the service ----
id "$SVC" >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$SVC"
for f in $FILES; do install -D -m 644 "$APP/$f" "$DEST/$f"; done
echo '{ "type": "module" }' > "$DEST/package.json"
chmod 755 "$DEST" "$DEST/server" "$DEST/api" "$DEST/api/_lib"; chmod 644 "$DEST/package.json"
(
  umask 077
  cat > "$ENV.new" <<EOV
# Read by signudoc-edge. Written by setup-sign-edge.sh.
NODE_ENV=production
PUBLIC_SIGN_URL=$PUBLIC
EDGE_INTERNAL_URL=$INTERNAL
EDGE_SIGN_PORT=3010
EDGE_RELAY_PORT=3011
RESEND_API_KEY=$KEY
EDGE_EMAIL_FROM=$FROM
EDGE_SEAL_HELP_URL=$HELP
SES_REGION=${SES[SES_REGION]}
SES_ACCESS_KEY_ID=${SES[SES_ACCESS_KEY_ID]}
SES_SECRET_ACCESS_KEY=${SES[SES_SECRET_ACCESS_KEY]}
EOV
)
mv "$ENV.new" "$ENV"

cat > "$UNIT" <<EOS
[Unit]
Description=SignuDoc public signing pages and mail relay
After=network-online.target
[Service]
User=$SVC
WorkingDirectory=$DEST
EnvironmentFile=$ENV
ExecStart=/usr/bin/node server/sign-edge.mjs
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
CapabilityBoundingSet=
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
MemoryMax=1G
[Install]
WantedBy=multi-user.target
EOS
systemctl daemon-reload
systemctl enable signudoc-edge
systemctl restart signudoc-edge
wait_for -f http://127.0.0.1:3010/healthz || die "signudoc-edge did not start; see journalctl -u signudoc-edge. SignuDoc was not changed."

# ---- point SignuDoc at it (the file stays 0600; the first original is kept for rollback) ----
[ -f "$BACKUP" ] || { cp -p "$SENV" "$BACKUP"; chmod 600 "$BACKUP"; }
set_kv "$SENV" BETTER_AUTH_URL "$INTERNAL"
set_kv "$SENV" APP_URL "$PUBLIC"
set_kv "$SENV" RESEND_API_KEY "$KEY"
set_kv "$SENV" RESEND_BASE_URL http://127.0.0.1:3011
set_kv "$SENV" RESEND_FROM_EMAIL "$FROM"
systemctl restart signudoc
wait_for http://127.0.0.1:3000/api/auth/ok || echo "warning: SignuDoc has not answered yet; see journalctl -u signudoc."

# the app keeps calling SignuDoc at the internal address and frames the public one
if [ -f "$CRED" ]; then
  node "$APP/server/connect-signudoc.mjs" --signudoc-env "$SENV" --app-env "$AENV" --cred-file "$CRED" || { app_addresses; echo "connect-signudoc did not finish (see above). Fix it and run: node $APP/server/connect-signudoc.mjs"; }
else
  app_addresses
  echo "There is no $CRED, so only the app's two SignuDoc addresses were written. Run connect-signudoc to allow the signing frame (SIGNING.md)."
fi

cat <<EOV

signudoc-edge: $(systemctl is-active signudoc-edge)
Signing links now use $PUBLIC. Administrators keep using the internal address.
The Cloudflare Tunnel public hostname for ${PUBLIC#https://} must point at http://127.0.0.1:3010 (not 3000).

To turn the public pages off:  systemctl disable --now signudoc-edge   (this also stops email)
To roll everything back (the copy is from before the first run, so later edits to $SENV are lost; to keep them,
instead set APP_URL to the BETTER_AUTH_URL value and remove BETTER_AUTH_URL, RESEND_BASE_URL, RESEND_FROM_EMAIL and
the relay's RESEND_API_KEY):
  cp -p $BACKUP $SENV && systemctl restart signudoc
  node $APP/server/connect-signudoc.mjs
  systemctl disable --now signudoc-edge
If connect-signudoc cannot run (no $CRED), instead delete the SIGNUDOC_PUBLIC_URL line from $AENV and run:
  systemctl restart equity-ledger
  (and remove the tunnel's public hostname)
EOV
