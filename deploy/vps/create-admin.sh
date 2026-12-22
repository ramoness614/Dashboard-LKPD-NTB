#!/usr/bin/env bash
# Create (or promote) a dashboard admin on the self-hosted InsForge.
# Run ON THE VPS, interactively, so the password never leaves the SSH session:
#
#   ssh -t root@203.194.114.80 bash /opt/lkpd/create-admin.sh
#
# Creates the user through the local API (127.0.0.1, not over the internet)
# with the admin key — works while public sign-up is disabled — then marks the
# email verified and adds the user to public.app_admin.
# Safe to re-run for an existing account (only grants admin again).
set -euo pipefail
cd /opt/insforge

read -rp "Email admin: " EMAIL
[ -n "$EMAIL" ] || { echo "Email kosong."; exit 1; }
read -rsp "Password baru (min. 8 karakter): " PW; echo
read -rsp "Ulangi password: " PW2; echo
[ "$PW" = "$PW2" ] || { echo "Password tidak sama."; exit 1; }
[ "${#PW}" -ge 8 ] || { echo "Password minimal 8 karakter."; exit 1; }

esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
BODY=$(printf '{"email":"%s","password":"%s"}' "$(esc "$EMAIL")" "$(esc "$PW")")
unset PW PW2

# Public sign-up is disabled (auth config disableSignup=true), so create the
# user with the admin API key. Key and body go through a file / stdin so
# neither the key nor the password shows up in `ps`.
KEY=$(grep '^ACCESS_API_KEY=' .env | cut -d= -f2-)
[ -n "$KEY" ] || { echo "ACCESS_API_KEY tidak ditemukan di /opt/insforge/.env"; exit 1; }
RESP=$(curl -s -X POST http://127.0.0.1:7130/api/auth/users \
  -H 'Content-Type: application/json' -H @<(printf 'Authorization: Bearer %s\n' "$KEY") \
  --data-binary @- <<<"$BODY")
unset KEY
unset BODY
if printf '%s' "$RESP" | grep -q '"error"'; then
  echo "Info pendaftaran: $(printf '%s' "$RESP" | sed -E 's/.*"message":"([^"]*)".*/\1/')"
  echo "(Jika akun sudah ada, lanjut memberi hak admin.)"
fi

docker compose exec -T postgres psql -U postgres -d insforge -v ON_ERROR_STOP=1 -qtA \
  -v email="$EMAIL" <<'SQL'
UPDATE auth.users SET email_verified = true WHERE lower(email) = lower(:'email');
INSERT INTO public.app_admin (user_id)
  SELECT id FROM auth.users WHERE lower(email) = lower(:'email')
  ON CONFLICT DO NOTHING;
SELECT CASE WHEN count(*) = 1 THEN 'OK: ' || :'email' || ' sekarang admin dashboard.'
            ELSE 'GAGAL: akun ' || :'email' || ' tidak ditemukan.' END
FROM public.app_admin a JOIN auth.users u ON u.id = a.user_id
WHERE lower(u.email) = lower(:'email');
SQL
