import { handlePositions, initializePositions, positionMode } from './positions.mjs';
import positionForm from './position-form.mjs';
import { handlePositionSession, hasPositionSession, initializePositionSessions, positionCookie } from './position-session.mjs';

const route = '/_hooks/tradingview';
const kinds = new Set(['horizontal', 'trendline', 'weekly-band', 'test']);
const weekMs = 7 * 24 * 60 * 60 * 1000;
const cooldownMs = 30 * 60 * 1000;
const liveWindowMs = 5 * 60 * 1000;
const desktopTag = 'desktop-alerts-v1';

function reply(status, data) {
  return Response.json(data, {
    status,
    headers: {
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'Cache-Control': 'no-store',
    },
  });
}

async function authorized(value, secret) {
  if (typeof value !== 'string' || typeof secret !== 'string' || secret.length < 32) return false;
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([value, secret].map(async (text) =>
    new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)))));
  let different = 0;
  for (let i = 0; i < left.length; i++) different |= left[i] ^ right[i];
  return different === 0;
}

async function readAlert(request, maxBytes = 4096) {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) return null;
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  } finally {
    reader.cancel().catch(() => {});
  }
}

function normalize(alert) {
  if (typeof alert.symbol !== 'string' || !/^[A-Z0-9][A-Z0-9:_.!/-]{0,63}$/i.test(alert.symbol)
      || !kinds.has(alert.kind) || typeof alert.triggeredAt !== 'string'
      || !Number.isFinite(Date.parse(alert.triggeredAt))
      || !['number', 'string'].includes(typeof alert.price)
      || !Number.isFinite(Number(alert.price)) || Number(alert.price) <= 0) return null;
  const triggeredAt = Date.parse(alert.triggeredAt);
  if (triggeredAt < Date.now() - weekMs || triggeredAt > Date.now() + 300_000) return null;
  return {
    symbol: alert.symbol.toUpperCase(),
    kind: alert.kind,
    triggeredAt: new Date(triggeredAt).toISOString(),
    price: Number(alert.price),
  };
}

function servePositionForm() {
  return new Response(positionForm, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  } });
}

export default {
  async fetch(request, env) {
    const { pathname, searchParams } = new URL(request.url);
    if (pathname !== route && !pathname.startsWith(route + '/')) return env.ASSETS.fetch(request);

    if (pathname === route + '/positions' && request.method === 'GET') {
      return servePositionForm();
    }
    const positionRoot = route + '/positions';
    const privatePath = pathname.match(/^\/_hooks\/tradingview\/positions\/open\/([a-f0-9]{64})$/);
    if (privatePath && request.method === 'GET') {
      if (!env.TRADINGVIEW_INBOX || !await authorized(privatePath[1], env.TV_POSITION_TOKEN)) {
        return reply(404, { error: 'not_found' });
      }
      const headers = new Headers();
      const cookie = request.headers.get('Cookie');
      if (cookie) headers.set('Cookie', cookie);
      const session = await env.TRADINGVIEW_INBOX.getByName('primary').fetch('https://inbox/position-session/direct', {
        method: 'GET', headers,
      });
      if (!session.ok) return reply(503, { error: 'session_unavailable' });
      const response = servePositionForm();
      const sessionCookie = session.headers.get('Set-Cookie');
      if (sessionCookie) response.headers.set('Set-Cookie', sessionCookie);
      return response;
    }
    if (pathname === positionRoot + '/api' || pathname.startsWith(positionRoot + '/session/')) {
      if (!env.TRADINGVIEW_INBOX) return reply(503, { error: 'not_configured' });
      const authorization = request.headers.get('authorization') ?? '';
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      const desktop = await authorized(token, env.TV_INBOX_TOKEN);
      const action = pathname.slice(positionRoot.length);
      if (!['/api', '/session/issue', '/session/redeem', '/session/logout'].includes(action)) {
        return reply(404, { error: 'not_found' });
      }
      if (action === '/session/issue' && !desktop) return reply(401, { error: 'unauthorized' });
      if (request.method === 'POST' && !desktop && request.headers.get('Origin') !== new URL(request.url).origin) {
        return reply(403, { error: 'origin_required' });
      }
      const internal = action === '/api' ? '/positions' : '/position-session/' + action.split('/').at(-1);
      const headers = new Headers();
      if (desktop) headers.set('x-position-source', 'desktop');
      const cookie = request.headers.get('Cookie');
      if (cookie) headers.set('Cookie', cookie);
      return env.TRADINGVIEW_INBOX.getByName('primary').fetch('https://inbox' + internal, {
        method: request.method, body: request.body, headers,
      });
    }

    if (pathname === route && request.method === 'POST') {
      if (!env.TV_WEBHOOK_TOKEN || !env.TRADINGVIEW_INBOX) return reply(503, { error: 'not_configured' });
      const incoming = await readAlert(request);
      if (!await authorized(incoming?.token, env.TV_WEBHOOK_TOKEN)) return reply(401, { error: 'unauthorized' });
      const event = normalize(incoming);
      if (!event) return reply(400, { error: 'invalid_alert' });
      const inbox = env.TRADINGVIEW_INBOX.getByName('primary');
      return inbox.fetch('https://inbox/ingest', { method: 'POST', body: JSON.stringify(event) });
    }

    const ack = pathname.match(/^\/_hooks\/tradingview\/inbox\/([a-f0-9]{64})$/);
    const stream = request.method === 'GET' && pathname === route + '/stream';
    if (stream || (request.method === 'GET' && pathname === route + '/inbox')
        || (request.method === 'POST' && ack)) {
      if (!env.TV_INBOX_TOKEN || !env.TRADINGVIEW_INBOX) return reply(503, { error: 'not_configured' });
      const authorization = request.headers.get('authorization') ?? '';
      if (!authorization.startsWith('Bearer ') || !await authorized(authorization.slice(7), env.TV_INBOX_TOKEN)) {
        return reply(401, { error: 'unauthorized' });
      }
      const inbox = env.TRADINGVIEW_INBOX.getByName('primary');
      if (stream) {
        if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
          return reply(426, { error: 'websocket_required' });
        }
        return inbox.fetch('https://inbox/stream', { headers: { Upgrade: 'websocket' } });
      }
      const target = ack ? 'https://inbox/ack/' + ack[1]
        : searchParams.get('dispatch') === '1' ? 'https://inbox/ready' : 'https://inbox/pending';
      return inbox.fetch(target, { method: request.method });
    }
    return reply(404, { error: 'not_found' });
  },
};

export class TradingViewInbox {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    initializePositions(this.sql);
    initializePositionSessions(this.sql);
    this.sql.exec('CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, event TEXT NOT NULL, received INTEGER NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0)');
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const readPositionJson = req => readAlert(req, 8192);
    if (pathname.startsWith('/position-session/')) {
      return handlePositionSession(request, this.sql, reply, readPositionJson);
    }
    if (pathname === '/positions') {
      if (request.headers.get('x-position-source') !== 'desktop' && !await hasPositionSession(this.sql, positionCookie(request))) {
        return reply(401, { error: 'setup_required' });
      }
      return handlePositions(request, this.sql, reply, readPositionJson);
    }
    if (pathname === '/stream') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
        return reply(426, { error: 'websocket_required' });
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server, [desktopTag]);
      const recent = this.sql.exec(
        "SELECT event FROM alerts WHERE acknowledged = 0 AND received >= ? AND json_extract(event, '$.dispatch') = 'eligible' ORDER BY received, id LIMIT 20",
        Date.now() - liveWindowMs,
      ).toArray();
      server.send(JSON.stringify({ type: 'ready' }));
      for (const { event } of recent) server.send(JSON.stringify({ type: 'alert', event: JSON.parse(event) }));
      return new Response(null, { status: 101, webSocket: client });
    }
    this.sql.exec('DELETE FROM alerts WHERE received < ?', Date.now() - weekMs);
    if (pathname === '/ingest') {
      const event = await request.json();
      const bytes = new TextEncoder().encode(JSON.stringify(event));
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      const id = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const receivedAt = Date.now();
      const previous = this.sql.exec(
        "SELECT received FROM alerts WHERE json_extract(event, '$.dispatch') = 'eligible' AND received > ? ORDER BY received DESC LIMIT 1",
        receivedAt - cooldownMs,
      ).toArray()[0];
      const mode = positionMode(this.sql);
      const dispatch = event.kind === 'test' ? 'test'
        : mode !== 'flat' ? 'position_' + mode : previous ? 'suppressed' : 'eligible';
      const payload = { id, ...event, receivedAt: new Date(receivedAt).toISOString(), dispatch };
      const result = this.sql.exec('INSERT OR IGNORE INTO alerts (id, event, received) VALUES (?, ?, ?)', id, JSON.stringify(payload), receivedAt);
      if (result.rowsWritten && dispatch === 'eligible') {
        const frame = JSON.stringify({ type: 'alert', event: payload });
        for (const socket of this.ctx.getWebSockets(desktopTag)) {
          if (socket.readyState === WebSocket.OPEN) {
            try { socket.send(frame); } catch { /* Reconnect replays recent unacknowledged events. */ }
          }
        }
      }
      return result.rowsWritten
        ? reply(202, { id, status: 'queued', dispatch })
        : reply(200, { id, status: 'duplicate' });
    }
    if (pathname === '/pending') {
      const pending = this.sql.exec('SELECT event FROM alerts WHERE acknowledged = 0 ORDER BY received, id LIMIT 20').toArray();
      return reply(200, { events: pending.map(({ event }) => JSON.parse(event)) });
    }
    if (pathname === '/ready') {
      const pending = this.sql.exec("SELECT event FROM alerts WHERE acknowledged = 0 AND json_extract(event, '$.dispatch') = 'eligible' ORDER BY received, id LIMIT 20").toArray();
      return reply(200, { events: pending.map(({ event }) => JSON.parse(event)) });
    }
    if (pathname.startsWith('/ack/')) {
      this.sql.exec('UPDATE alerts SET acknowledged = 1 WHERE id = ?', pathname.slice(5));
      return reply(200, { status: 'acknowledged' });
    }
    return reply(404, { error: 'not_found' });
  }

  webSocketClose(socket, code) {
    if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code)) socket.close(code);
    else socket.close();
  }
}
