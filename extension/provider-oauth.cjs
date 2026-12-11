'use strict';

const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');

// OpenRouter provisions a user-controlled API key through its public PKCE flow.
async function authorizeOpenRouter(openBrowser, signal, exchange = fetch) {
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('hex');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
  let resolveCode;
  let rejectCode;
  const codeReady = new Promise((resolve, reject) => { resolveCode = resolve; rejectCode = reject; });
  // Opening the browser can still be pending when the panel is closed.
  codeReady.catch(() => {});
  let consumed = false;
  let callback;
  const server = http.createServer((req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'", Connection: 'close' });
      res.end(text);
    };
    let url;
    try { url = new URL(req.url, callback); } catch { return reply(400, 'Invalid callback.'); }
    if (req.method !== 'GET' || req.headers.host !== callback.host || url.origin !== callback.origin ||
        url.pathname !== callback.pathname || consumed) return reply(404, 'Unknown callback.');
    // A denial omits state. Its per-attempt callback path still binds the request.
    if (url.searchParams.get('state') !== state && !(url.searchParams.has('error') && !url.searchParams.has('state'))) return reply(404, 'Unknown callback.');
    const code = url.searchParams.get('code');
    if (url.searchParams.has('error') || !code || code.length > 4096) {
      consumed = true;
      reply(200, 'Sign-in was cancelled. Return to Antigravity.');
      rejectCode(new Error('Sign-in was cancelled.'));
      return;
    }
    consumed = true;
    reply(200, 'Authorization received. Return to Custom Providers in Antigravity.');
    resolveCode(code);
  });
  const abort = () => rejectCode(new Error('Sign-in was cancelled or timed out. Try again.'));
  server.on('error', () => rejectCode(new Error('The local sign-in callback is unavailable.')));
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    callback = new URL('http://localhost:' + server.address().port + '/callback/' + randomBytes(16).toString('hex'));
    const url = new URL('https://openrouter.ai/auth');
    for (const [key, value] of Object.entries({ callback_url: callback.href, code_challenge: challenge,
      code_challenge_method: 'S256', state })) url.searchParams.set(key, value);
    deadline.throwIfAborted();
    deadline.addEventListener('abort', abort, { once: true });
    if (!await openBrowser(url.href)) throw new Error('The authorization page could not be opened.');
    const code = await codeReady;
    const response = await exchange('https://openrouter.ai/api/v1/auth/keys', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: deadline,
      body: JSON.stringify({ code, code_verifier: verifier, code_challenge_method: 'S256' }) });
    if (!response.ok) throw new Error('OpenRouter declined authorization (HTTP ' + response.status + '). Try signing in again.');
    const { key } = await response.json();
    if (typeof key !== 'string' || !key.trim()) throw new Error('OpenRouter did not issue a key.');
    return key;
  } finally {
    deadline.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

module.exports = { authorizeOpenRouter };
