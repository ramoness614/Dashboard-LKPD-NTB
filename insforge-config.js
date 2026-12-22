/* ============================================================================
 * insforge-config.js — Frontend connection to the self-hosted InsForge backend.
 *
 * Production runs on the VPS behind Caddy, which serves this dashboard and
 * proxies /api/* and /functions/* to InsForge on the same origin. So the base
 * URL is simply the page's own origin: it works on the bare IP today and on a
 * domain later without editing this file.
 *
 *   baseUrl : same origin in production; DEV_BACKEND when opened from
 *             localhost / a file (local preview talks to the VPS).
 *   anonKey : public anon key of the self-hosted instance
 *             -> ACCESS_ANON_KEY in /opt/insforge/.env on the VPS
 *
 * The anon key is safe to expose in the browser (RLS makes all dashboard data
 * public-read). NEVER put the admin API key (ik_...) or OPENROUTER_API_KEY here.
 * ========================================================================== */
(function () {
  var DEV_BACKEND = 'https://ntb.lkpd.cloud';
  var ANON_KEY = 'anon_4e5ca407c89e3ee454fda4ba3bbaf8d4ddca8ab9';

  var host = window.location.hostname;
  var isLocal = !host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  var BASE_URL = isLocal ? DEV_BACKEND : window.location.origin;

  if (BASE_URL && ANON_KEY) {
    window.APBD_CONFIG = {
      baseUrl: BASE_URL,
      anonKey: ANON_KEY,
      storageBucket: 'reports',
      // Pinned so a new SDK release cannot silently change behaviour.
      sdkUrl: 'https://esm.sh/@insforge/sdk@1.5.2',
    };
  }
  // else: leave window.APBD_CONFIG undefined -> dashboard stays in demo mode.
})();
