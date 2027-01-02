const ttl = 24 * 60 * 60 * 1000;
const sessionTtl = 90 * ttl;
const keyPattern = /^[a-f0-9]{64}$/;
const cookieName = '__Secure-nikkei-position';
const cookiePath = '/_hooks/tradingview/positions';

function createToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function initializePositionSessions(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS position_pairing (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS position_sessions (digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
}

export function positionCookie(request) {
  const cookies = request.headers.get('Cookie') ?? '';
  return cookies.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(cookieName + '='))?.slice(cookieName.length + 1) ?? '';
}

export async function hasPositionSession(sql, token) {
  if (!keyPattern.test(token)) return false;
  return sql.exec('SELECT 1 FROM position_sessions WHERE digest = ? AND expires > ?', await digest(token), Date.now()).toArray().length > 0;
}

function formatSessionCookie(token, maxAge) {
  return cookieName + '=' + token + '; Path=' + cookiePath
    + '; Max-Age=' + maxAge + '; Secure; HttpOnly; SameSite=Strict';
}

function sessionResponse(reply, token, maxAge) {
  const response = reply(200, { ok: true });
  response.headers.set('Set-Cookie', formatSessionCookie(token, maxAge));
  return response;
}

export async function handlePositionSession(request, sql, reply, readJson) {
  const { pathname } = new URL(request.url);
  const now = Date.now();
  if (pathname === '/position-session/direct' && request.method === 'GET') {
    if (await hasPositionSession(sql, positionCookie(request))) return reply(200, { ok: true });
    const token = createToken();
    sql.exec('DELETE FROM position_sessions WHERE expires <= ?', now);
    sql.exec('INSERT INTO position_sessions (digest, expires) VALUES (?, ?)', await digest(token), now + sessionTtl);
    return sessionResponse(reply, token, sessionTtl / 1000);
  }
  if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  if (pathname === '/position-session/issue') {
    const key = createToken();
    const hash = await digest(key);
    sql.exec('DELETE FROM position_pairing WHERE expires <= ?', now);
    sql.exec('INSERT INTO position_pairing (digest, expires) VALUES (?, ?)', hash, now + ttl);
    return reply(201, { key, expires: new Date(now + ttl).toISOString() });
  }
  if (pathname === '/position-session/redeem') {
    const data = await readJson(request);
    if (!keyPattern.test(data?.key ?? '')) return reply(400, { error: 'invalid_setup_link' });
    const token = createToken();
    const [hash, sessionHash] = await Promise.all([digest(data.key), digest(token)]);
    const consumed = sql.exec('DELETE FROM position_pairing WHERE digest = ? AND expires > ?', hash, now);
    if (!consumed.rowsWritten) return reply(401, { error: 'invalid_setup_link' });
    sql.exec('DELETE FROM position_sessions WHERE expires <= ?', now);
    sql.exec('INSERT INTO position_sessions (digest, expires) VALUES (?, ?)', sessionHash, now + sessionTtl);
    return sessionResponse(reply, token, sessionTtl / 1000);
  }
  const token = positionCookie(request);
  if (keyPattern.test(token)) sql.exec('DELETE FROM position_sessions WHERE digest = ?', await digest(token));
  return sessionResponse(reply, '', 0);
}
