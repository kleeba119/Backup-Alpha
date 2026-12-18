import { handle } from './api.js';
import { withTurso } from './turso-entry.js';

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(request);   // the panel's pages, scripts and images
    try {
      return await handle(request, await withTurso(env));
    } catch (e) {
      console.error('Startup failed:', e.message);
      return new Response(JSON.stringify({ error: 'Database is not available. Check the Turso settings.' }), { status: 503, headers: { 'content-type': 'application/json' } });
    }
  },
};
