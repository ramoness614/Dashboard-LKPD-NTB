#!/usr/bin/env bash
# Daily backup for Dashboard LKPD NTB on the VPS (installed at /opt/lkpd).
#   - Postgres dump + .env copy via InsForge's own deploy/backup.sh
#   - uploaded files (storage-data volume) as a tar.gz
# Keeps RETENTION_DAYS days in /opt/insforge/backups. Scheduled by
# /etc/cron.d/lkpd-backup; log: /var/log/lkpd-backup.log
#
# NOTE: backups stay on this same server. Copy them off the VPS regularly
# (e.g. scp root@<vps>:/opt/insforge/backups/* to another machine).
set -euo pipefail
umask 077

export RETENTION_DAYS="${RETENTION_DAYS:-14}"
BACKUP_DIR=/opt/insforge/backups
STAMP="$(date +%Y%m%d_%H%M%S)"

/opt/insforge/deploy/backup.sh

VOL="$(docker volume ls -q | grep -E '(^|_)storage-data$' | head -1)"
if [ -n "$VOL" ]; then
  docker run --rm -v "$VOL":/data:ro -v "$BACKUP_DIR":/backup alpine \
    tar czf "/backup/storage_$STAMP.tar.gz" -C /data .
  chmod 600 "$BACKUP_DIR/storage_$STAMP.tar.gz"
  find "$BACKUP_DIR" -name 'storage_*.tar.gz' -mtime +"$RETENTION_DAYS" -delete
  echo "[$(date -Iseconds)] Storage backup completed: storage_$STAMP.tar.gz"
else
  echo "[$(date -Iseconds)] WARNING: storage-data volume not found, skipped" >&2
fi
