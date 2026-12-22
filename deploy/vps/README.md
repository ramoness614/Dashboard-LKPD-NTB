# Deploy VPS — Dashboard LKPD NTB

Produksi: **https://ntb.lkpd.cloud** (panel admin: `/admin`), VPS Rumahweb `203.194.114.80`
(AlmaLinux 8, 1 vCPU, 2 GB RAM + 2 GB swap). Tanpa Coolify — VPS di bawah syarat minimumnya.

## Susunan di server

| Lokasi | Isi |
|---|---|
| `/opt/insforge` | InsForge self-hosted (resmi, `deploy/setup.sh`). Secret di `.env` (jangan di-commit). API hanya di `127.0.0.1:7130`. |
| `/opt/lkpd` | Caddy (`docker-compose.yml`, `Caddyfile` dari folder ini) + `site/` (file frontend). HTTPS otomatis Let's Encrypt. |
| `/opt/lkpd/.env` | `SITE_DOMAIN=ntb.lkpd.cloud`, `IP_MODE=redirect` (akses lewat IP dialihkan ke HTTPS). |
| `/opt/insforge/backups` | Backup harian (14 hari). |

Caddy menyajikan dashboard dan meneruskan `/api/*`, `/functions/*`, `/socket.io/*` ke InsForge, jadi
frontend dan backend satu origin (tanpa CORS).

## Pekerjaan rutin (dari PC ini, Git Bash / PowerShell)

```bash
# Deploy ulang frontend (index.html, admin.html, insforge-config.js, web/*.js)
bash deploy/vps/deploy-frontend.sh

# Deploy ulang edge function (CLI sudah di-link ke https://ntb.lkpd.cloud)
npx @insforge/cli functions deploy import-report --file functions/import-report/index.js
npx @insforge/cli functions deploy generate-recommendations --file functions/generate-recommendations/index.js

# Tambah admin baru (password diketik sendiri di sesi SSH)
ssh -t root@203.194.114.80 bash /opt/lkpd/create-admin.sh
```

Konfigurasi Caddy berubah → salin `Caddyfile`/`docker-compose.yml` ke `/opt/lkpd` lalu
`cd /opt/lkpd && docker compose up -d --force-recreate`.

## Edge function self-hosted — beda dengan cloud

Runtime Deno di versi self-hosted menjalankan kode lewat `new Function(...)` dengan `import: false`:

- JavaScript biasa, **tanpa `import`**, ekspor dengan `module.exports = async function (req) {...}`.
- Yang tersedia hanya `createClient` dan `Deno.env.get()` (secret). Admin client:
  `createClient({ baseUrl, accessToken: apiKey, isServerMode: true })`.
- `npm:xlsx` tidak bisa dimuat → file Excel dibaca di browser admin (SheetJS), function menerima `sheets`.

## Keamanan

- Pendaftaran akun publik **ditutup** (`disableSignup=true`); admin dibuat lewat `create-admin.sh`
  memakai admin key. Hak admin = baris di `public.app_admin`.
- Anon key di `insforge-config.js` memang publik (RLS: data hanya bisa dibaca). Admin key (`ik_...`)
  dan `OPENROUTER_API_KEY` hanya ada di server.

## Backup & restore

Cron `/etc/cron.d/lkpd-backup` menjalankan `/opt/lkpd/backup-daily.sh` setiap hari pukul 02.30 WIB
(log: `/var/log/lkpd-backup.log`): dump Postgres (`db_*.sql`), salinan `.env` (`env_*.bak`), dan
file unggahan (`storage_*.tar.gz`). Backup ada di server yang sama — salin berkala ke tempat lain:

```bash
scp "root@203.194.114.80:/opt/insforge/backups/*" ./backup-lkpd/
```

Restore database dari dump (menimpa data yang ada):

```bash
cd /opt/insforge
docker compose exec -T postgres psql -U postgres -d insforge < backups/db_YYYYMMDD_HHMMSS.sql
docker compose exec -T postgres psql -U postgres -d insforge -c "NOTIFY pgrst, 'reload schema';"
```
