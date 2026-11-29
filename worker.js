// Cloudflare Worker entry point.
// The website itself (dist/, built by the build command) is served by Cloudflare's static assets
// before this code runs; only requests that match no file reach fetch() below.
// The route logic lives in server/*.mjs so it can be tested with plain Node.
import analyzePhoto from './server/analyze-photo.mjs';
import { handleConfig, handleHealthIngest, handlePush, runReminders } from './server/life-api.mjs';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/analyze-photo') return analyzePhoto(request, env);
    if (pathname === '/api/config') return handleConfig(env);
    if (pathname === '/api/health-ingest') return handleHealthIngest(request, env);
    if (pathname === '/api/push') return handlePush(request, env);
    return env.ASSETS.fetch(request); // anything else: the normal "not found" from the static files
  },
  // Cron Trigger (wrangler.jsonc): every 5 minutes, send any reminder that has come due.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runReminders(env).then((r) => console.log(JSON.stringify(r))).catch((e) => console.error(e)));
  },
};
