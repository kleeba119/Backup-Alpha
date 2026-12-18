import { handle } from '../../src/api.js';
import { withTurso } from '../../src/turso-entry.js';

export const onRequest = async ({ request, env }) => {
  try {
    return await handle(request, await withTurso(env));
  } catch (e) {
    console.error('Startup failed:', e.message);
    return new Response(JSON.stringify({ error: 'Database is not available. Check the Turso settings.' }), { status: 503, headers: { 'content-type': 'application/json' } });
  }
};
