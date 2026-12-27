#!/usr/bin/env bash
# Run on the server as root, over Tailscale, once `tailscale up` has finished: closes the public SSH port that
# cloud-init.yaml opened for the first login. From then on the server answers over Tailscale only.
set -euo pipefail
# `tailscale status` fails while it is stopped or signed out
tailscale status >/dev/null 2>&1 || { echo "Tailscale is not connected yet. Run 'tailscale up' first, or you lose access." >&2; exit 1; }
ufw status | grep -q 'tailscale0' || { echo "The firewall has no rule for tailscale0, so nothing was changed." >&2; exit 1; }
ufw delete allow 22/tcp
ufw status
