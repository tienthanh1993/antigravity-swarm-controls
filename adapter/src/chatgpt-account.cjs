'use strict';

const path = require('node:path');
const http = require('node:http');
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const { createRemoteJWKSet } = require('jose/jwks/remote');
const { jwtVerify } = require('jose/jwt/verify');
const { AccountVault } = require('./chatgpt-vault.cjs');

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const endpoint = resource + '/responses';
const register = 'dynamic_agent_client';
const planScope = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + planScope;
const usageUrl = 'https://chatgpt.com/settings/usage';
const { sharedModelDirectory: defaultDirectory } = require('./sharedDirectory.ts');
const required = text => { throw new Error(text); };
const accountById = (state, id) => state.profiles.find(p => p.id === id) || required('Choose a saved ChatGPT account.');
const grantsAccess = tokens => tokens?.scopes.includes(planScope) && tokens.scopes.includes('resource.invoke');
const timestamp = value => typeof value === 'string' && !/^\d+$/.test(value) ? Date.parse(value) : Number(value) * (Number(value) > 1e12 ? 1 : 1000);
const publicProfile = p => ({ id: p.id, label: p.label, email: p.email, connected: !!p.tokens, sharing: !!grantsAccess(p.tokens) });

let signingKeys;
async function verifyIdentity(token, clientId, nonce) {
  signingKeys ||= createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
  let identity;
  try {
    ({ payload: identity } = await jwtVerify(token, signingKeys, {
      issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['sub', 'iat', 'exp'], clockTolerance: 15,
    }));
  } catch { throw new Error('The ChatGPT identity could not be verified. Try again.'); }
  if (typeof identity.sub !== 'string' || !identity.sub || (nonce && identity.nonce !== nonce) ||
      ((identity.azp || (Array.isArray(identity.aud) && identity.aud.length > 1)) && identity.azp !== clientId)) {
    throw new Error('ChatGPT returned an identity for a different sign-in.');
  }
  return { sub: identity.sub, email: typeof identity.email === 'string' ? identity.email : undefined };
}

async function authorize(hostId, profile, reconsent, openBrowser, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
  const verifier = randomBytes(48).toString('base64url');
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  let callback, done, fail;
  const result = new Promise((resolve, reject) => { done = resolve; fail = reject; });
  result.catch(() => {});
  let consumed = false;
  const server = http.createServer((req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer', Connection: 'close' });
      res.end(text);
    };
    let url;
    try { url = new URL(req.url, callback); } catch { return reply(400, 'Invalid callback.'); }
    if (consumed || req.method !== 'GET' || !callback || req.headers.host !== callback.host ||
        url.origin !== callback.origin || url.pathname !== callback.pathname || url.searchParams.get('state') !== state) {
      return reply(404, 'Unknown callback.');
    }
    consumed = true;
    if (url.searchParams.has('error')) {
      reply(200, 'Sign-in was declined. Return to Antigravity.');
      return fail(new Error('ChatGPT sign-in was declined.'));
    }
    const code = url.searchParams.get('code');
    const issued = url.searchParams.get('client_id');
    const clientId = issued || profile?.clientId;
    if (!code || code.length > 8192 || !clientId || clientId === register || !/^[a-zA-Z0-9_.-]{1,256}$/.test(clientId) ||
        (profile && issued && issued !== profile.clientId)) {
      reply(400, 'Invalid registration. Return to Antigravity.');
      return fail(new Error('ChatGPT did not return the expected client registration.'));
    }
    reply(200, 'Authorization received. Return to Custom Providers in Antigravity.');
    done({ clientId, code, verifier, nonce, redirect: callback.href });
  });
  const abort = () => fail(new Error('ChatGPT sign-in was cancelled or timed out.'));
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    callback = new URL('http://127.0.0.1:' + server.address().port + '/auth/callback');
    const url = new URL('/api/accounts/authorize', issuer);
    url.search = new URLSearchParams({ client_id: profile?.clientId || register, ext_agent_host_id: hostId,
      response_type: 'code', redirect_uri: callback.href, scope: scopes, resource, state, nonce,
      code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    if (!profile) url.searchParams.set('agent_name_hint', 'Antigravity Swarm Controls');
    if (profile?.tokens?.idToken) url.searchParams.set('id_token_hint', profile.tokens.idToken);
    if (profile?.email) url.searchParams.set('login_hint', profile.email);
    if (reconsent && profile) url.searchParams.set('prompt', 'consent');
    deadline.throwIfAborted();
    deadline.addEventListener('abort', abort, { once: true });
    if (!await openBrowser(url.href)) throw new Error('Could not open the ChatGPT sign-in page.');
    return await result;
  } finally {
    deadline.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
  }
}

function tokensFrom(body, previous) {
  if (typeof body.access_token !== 'string' || !body.access_token ||
      !Number.isFinite(body.expires_in) || body.expires_in <= 0 || String(body.token_type).toLowerCase() !== 'bearer') {
    throw new Error('ChatGPT returned an incomplete token response. Sign in again.');
  }
  return { access: body.access_token, refresh: body.refresh_token || previous?.refresh, idToken: body.id_token || previous?.idToken,
    scopes: typeof body.scope === 'string' ? body.scope.split(/\s+/) : previous?.scopes || [],
    expires: Date.now() + body.expires_in * 1000, earliestRefresh: timestamp(body.earliest_refresh_at) || 0 };
}

class ChatGPTAccounts {
  constructor(directory = defaultDirectory(), options = {}) {
    this.vault = options.vault || new AccountVault(directory);
    this.fetch = options.fetch || fetch;
    this.verify = options.verify || verifyIdentity;
  }
  async profiles() { return (await this.vault.read()).profiles.map(publicProfile); }
  async withAccess(id, expectedSharing, operation) {
    return this.vault.update(state => {
      const profile = publicProfile(accountById(state, id));
      if (profile.sharing !== expectedSharing) throw new Error('ChatGPT account access changed. Refresh Custom Providers.');
      return operation(profile);
    });
  }
  async exchange(fields, signal) {
    const response = await this.fetch(issuer + '/api/accounts/oauth/token', { method: 'POST', redirect: 'error',
      body: new URLSearchParams({ ...fields, resource }), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error('ChatGPT could not renew or authorize access (HTTP ' + response.status + ').'), {
      invalidGrant: data?.error === 'invalid_grant' || data?.error?.code === 'invalid_grant',
    });
    return data;
  }
  async signIn(id, openBrowser, signal) {
    const { hostId, previous } = await this.vault.update(state => {
      state.hostId ||= 'urn:uuid:' + randomUUID();
      return { hostId: state.hostId, previous: id ? accountById(state, id) : undefined };
    });
    const grant = await authorize(hostId, previous, previous && !grantsAccess(previous.tokens), openBrowser, signal);
    const attempt = randomUUID();
    const profileId = await this.vault.update(state => {
      let p = state.profiles.find(p => p.clientId === grant.clientId);
      if (previous && (previous.id !== p?.id || previous.revision !== p.revision)) throw new Error('This account changed in another window. Try again.');
      if (!p) { p = { id: randomUUID(), label: 'Account ' + (state.profiles.length + 1), clientId: grant.clientId }; state.profiles.push(p); }
      p.attempt = attempt;
      return p.id;
    });
    const data = await this.exchange({ grant_type: 'authorization_code', client_id: grant.clientId, code: grant.code,
      code_verifier: grant.verifier, redirect_uri: grant.redirect }, signal);
    const tokens = tokensFrom(data);
    const identity = await this.verify(tokens.idToken, grant.clientId, grant.nonce);
    signal.throwIfAborted();
    return this.vault.update(state => {
      const p = accountById(state, profileId);
      if (p.attempt !== attempt || (p.sub && p.sub !== identity.sub)) throw new Error('The selected ChatGPT account changed. Sign in again.');
      Object.assign(p, { ...identity, tokens, revision: randomUUID() });
      delete p.pending; delete p.attempt;
      return publicProfile(p);
    });
  }
  async accessToken(id) {
    const usable = p => !p.pending && grantsAccess(p.tokens) && p.tokens.expires > Date.now() &&
      (p.tokens.expires > Date.now() + 60000 || p.tokens.earliestRefresh > Date.now());
    const current = accountById(await this.vault.read(), id);
    if (usable(current)) return current.tokens.access;
    const outcome = await this.vault.update(async state => {
      const p = accountById(state, id);
      if (usable(p)) return { access: p.tokens.access };
      if (!p.pending) {
        if (!grantsAccess(p.tokens) || !p.tokens.refresh) return { error: 'Sign in with ChatGPT and allow plan usage in Custom Providers.' };
        if (p.tokens.earliestRefresh > Date.now()) return { error: 'ChatGPT has not opened the refresh window. Sign in again.' };
        let rotated;
        try { rotated = await this.exchange({ grant_type: 'refresh_token', client_id: p.clientId, refresh_token: p.tokens.refresh }); }
        catch (error) {
          if (!error.invalidGrant) throw error;
          delete p.tokens;
          p.revision = randomUUID();
          return { error: 'The ChatGPT session expired. Reconnect the account in Custom Providers.' };
        }
        p.pending = { tokens: tokensFrom(rotated, p.tokens), verifyId: !!rotated.id_token };
      }
      // A rotated refresh token must survive a temporary signing-key lookup failure.
      if (p.pending.verifyId) {
        try {
          const identity = await this.verify(p.pending.tokens.idToken, p.clientId);
          if (identity.sub !== p.sub) {
            delete p.tokens; delete p.pending;
            return { error: 'ChatGPT returned another identity. Reconnect the account.' };
          }
        } catch { return { error: 'Could not verify the renewed ChatGPT session. Try again or reconnect.' }; }
      }
      p.tokens = p.pending.tokens;
      delete p.pending;
      p.revision = randomUUID();
      return grantsAccess(p.tokens) ? { access: p.tokens.access } : { error: 'Allow ChatGPT plan usage in Custom Providers.' };
    });
    if (outcome.error) throw new Error(outcome.error);
    return outcome.access;
  }
  async models(id, signal) {
    const access = await this.accessToken(id);
    const response = await this.fetch(resource + '/models', { redirect: 'error', headers: { Authorization: 'Bearer ' + access },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('ChatGPT model list returned HTTP ' + response.status +
      ([401, 403].includes(response.status) ? '. Reconnect the account and allow plan usage.' : '. Try again.'));
    const body = await response.json();
    if (!Array.isArray(body.models)) throw new Error('ChatGPT returned an invalid account model catalog.');
    const seen = new Set();
    return body.models.filter(item => item?.visibility === 'list').map(item => {
      if (typeof item.slug !== 'string' || !item.slug.trim() || /\s/.test(item.slug) || item.slug.length > 200 ||
          typeof item.display_name !== 'string' || !item.display_name.trim() || seen.has(item.slug)) throw new Error('ChatGPT returned an invalid model listing.');
      seen.add(item.slug);
      return item;
    });
  }
  async disconnect(id) {
    return this.vault.update(async state => {
      const p = accountById(state, id);
      const refresh = p.pending?.tokens.refresh || p.tokens?.refresh;
      let revoked = !refresh;
      if (refresh) {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await this.fetch(issuer + '/api/accounts/oauth/revoke', { method: 'POST', redirect: 'error',
              body: new URLSearchParams({ token: refresh, token_type_hint: 'refresh_token', client_id: p.clientId }), signal: AbortSignal.timeout(6000) });
            revoked = res.ok;
            if (revoked || res.status < 500) break;
          } catch { /* Clear local credentials even if remote revocation is offline. */ }
          if (!attempt) await new Promise(resolve => setTimeout(resolve, 300));
        }
      }
      delete p.tokens; delete p.pending; delete p.attempt;
      p.revision = randomUUID();
      return revoked;
    });
  }
}

module.exports = { ChatGPTAccounts, endpoint, usageUrl, verifyIdentity };
