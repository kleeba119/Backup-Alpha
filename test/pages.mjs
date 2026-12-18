import { startMock } from './mock-turso.mjs';
import { onRequest } from '../functions/api/[[path]].js';
const m = await startMock('tok'); let ok = 0; const bad = (n) => { console.log('FAIL', n); process.exitCode = 1; };
const env = { TURSO_DATABASE_URL: m.url, TURSO_AUTH_TOKEN: 'tok' };
let r = await onRequest({ request: new Request('http://x/api/state'), env }); (await r.json()).needsSetup === true ? ok++ : bad('api state');
r = await onRequest({ request: new Request('http://x/api/state'), env: { ...env, TURSO_AUTH_TOKEN: '' } }); r.status === 503 ? ok++ : bad('503 when not configured');
console.log('pages function checks passed', ok, 'of 2'); m.close();
