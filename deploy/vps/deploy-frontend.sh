#!/usr/bin/env bash
# Upload the dashboard's 3 runtime files to the VPS. Run from the repo root
# (Git Bash on Windows works):   bash deploy/vps/deploy-frontend.sh
# Needs SSH key access to root@$VPS.
set -euo pipefail

VPS="${VPS:-203.194.114.80}"
DEST=/opt/lkpd/site

cd "$(dirname "$0")/../.."
ssh "root@$VPS" "mkdir -p $DEST/web"
scp -q index.html admin.html insforge-config.js "root@$VPS:$DEST/"
scp -q web/insforge-client.js web/admin.js web/ntb-map3d.js web/skyline-chart.js web/donut-chart.js "root@$VPS:$DEST/web/"
echo "Frontend uploaded to $VPS:$DEST (Caddy serves it immediately)."
