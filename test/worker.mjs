import { startMock } from './mock-turso.mjs';
import worker from '../src/worker.js';
const m = await startMock('tok'); let ok = 0; const bad = (n) => { console.log('FAIL', n); process.exitCode = 1; };
const env = { TURSO_DATABASE_URL: m.url, TURSO_AUTH_TOKEN: 'tok', ASSETS: { fetch: async (r) => new Response('<html>panel</html>', { headers: { 'x-asset': new URL(r.url).pathname } }) } };
let r = await worker.fetch(new Request('http://x/'), env); (await r.text()).includes('panel') && r.headers.get('x-asset') === '/' ? ok++ : bad('static page');
r = await worker.fetch(new Request('http://x/api/state'), env); (await r.json()).needsSetup === true ? ok++ : bad('api state');
r = await worker.fetch(new Request('http://x/api/state'), { ...env, TURSO_AUTH_TOKEN: '' }); r.status === 503 ? ok++ : bad('503 when not configured');
console.log('worker checks passed', ok, 'of 3'); m.close();
