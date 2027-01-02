export function activePositions(sql) {
  return sql.exec('SELECT record FROM positions WHERE closed IS NULL ORDER BY opened, id').toArray()
    .map(({ record }) => {
      const trade = JSON.parse(record);
      const observations = sql.exec('SELECT strategy, details FROM position_observations WHERE position_id = ?', trade.id).toArray();
      return { ...trade, entryObservations: Object.fromEntries(observations.map(({ strategy, details }) => [strategy, JSON.parse(details)])) };
    });
}

export function positionMode(sql) {
  if (sql.exec('SELECT 1 FROM positions WHERE closed IS NULL LIMIT 1').toArray().length) return 'holding';
  return sql.exec('SELECT 1 FROM position_settings WHERE id = 1').toArray().length ? 'flat' : 'unknown';
}

export function initializePositions(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS positions (id TEXT PRIMARY KEY, transaction_id TEXT NOT NULL UNIQUE, record TEXT NOT NULL, opened TEXT NOT NULL, closed TEXT)');
  sql.exec('CREATE TABLE IF NOT EXISTS position_observations (position_id TEXT NOT NULL, strategy TEXT NOT NULL, details TEXT NOT NULL, PRIMARY KEY (position_id, strategy))');
  sql.exec('CREATE TABLE IF NOT EXISTS position_settings (id INTEGER PRIMARY KEY)');
}

const idPattern = /^[a-f0-9-]{36}$/i;
function validPrice(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
function normalizeTrade(data) {
  if (!['long', 'short'].includes(data.side) || !['roman', 'weekly', 'both'].includes(data.strategy)
    || !idPattern.test(data.transactionId ?? '')
    || typeof data.openedAt !== 'string' || !Number.isFinite(Date.parse(data.openedAt))
    || Date.parse(data.openedAt) > Date.now() + 120000
    || (typeof data.memo !== 'string' && data.memo != null)
    || (data.memo?.length ?? 0) > 1000
    || typeof data.product !== 'string' || data.product.trim().length < 1 || data.product.length > 80
    || ![data.entry, data.stop].every(validPrice)) return null;
  const required = data.strategy === 'both' ? ['roman', 'weekly'] : [data.strategy];
  const setups = {};
  for (const key of required) {
    const setup = data.setups?.[key];
    if (!setup || typeof setup.reason !== 'string' || !setup.reason.trim() || setup.reason.length > 100
      || !validPrice(setup.anchor) || !validPrice(setup.target)) return null;
    setups[key] = { reason: setup.reason.trim(), anchor: setup.anchor, target: setup.target };
  }
  return { openedAt: new Date(data.openedAt).toISOString(), product: data.product.trim(),
    side: data.side, strategy: data.strategy, entry: data.entry, stop: data.stop, setups, memo: data.memo?.trim() ?? '' };
}

export async function handlePositions(request, sql, reply, readJson) {
  const state = () => ({ mode: positionMode(sql), positions: activePositions(sql) });
  if (request.method === 'GET') return reply(200, state());
  if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  const data = await readJson(request);
  if (!data) return reply(400, { error: 'invalid_input' });
  if (data.action === 'confirm-flat') {
    if (positionMode(sql) === 'holding') return reply(409, { error: 'close_registered_positions_first' });
    sql.exec('INSERT OR IGNORE INTO position_settings (id) VALUES (1)');
    return reply(200, state());
  }
  if (data.action === 'open') {
    const trade = normalizeTrade(data);
    if (!trade) return reply(400, { error: 'invalid_trade' });
    const existing = sql.exec('SELECT id, record, closed FROM positions WHERE transaction_id = ?', data.transactionId).toArray()[0];
    if (existing) {
      const { id, ...saved } = JSON.parse(existing.record);
      if (JSON.stringify(saved) !== JSON.stringify(trade)) return reply(409, { error: 'request_id_conflict' });
      return reply(200, { ...state(), registered: id, alreadyClosed: Boolean(existing.closed) });
    }
    const id = crypto.randomUUID();
    sql.exec('INSERT INTO positions (id, transaction_id, record, opened) VALUES (?, ?, ?, ?)',
      id, data.transactionId, JSON.stringify({ id, ...trade }), trade.openedAt);
    sql.exec('INSERT OR IGNORE INTO position_settings (id) VALUES (1)');
    return reply(201, { ...state(), registered: id });
  }
  if (data.action === 'record-entry-observation' && idPattern.test(data.id ?? '')
      && ['roman', 'weekly'].includes(data.strategy)) {
    if (request.headers.get('x-position-source') !== 'desktop') return reply(403, { error: 'desktop_required' });
    const trade = sql.exec('SELECT record FROM positions WHERE id = ? AND closed IS NULL', data.id).toArray()[0];
    if (!trade || !Object.hasOwn(JSON.parse(trade.record).setups, data.strategy)) {
      return reply(404, { error: 'active_setup_not_found' });
    }
    const { rangeLow, rangeHigh, anchorAt, previousPrice, previousAt, targetPrice, bands, targetBand } = data.details ?? {};
    const validTime = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
    if (![rangeLow, rangeHigh, targetPrice].every(validPrice) || rangeLow >= rangeHigh || !validTime(anchorAt)
        || (data.strategy === 'weekly' && (!validPrice(previousPrice) || !validTime(previousAt)
          || typeof targetBand !== 'string' || !/^[+−-]?(?:0(?:\.[48])?)σ?$|^中央線$/.test(targetBand)))
        || (data.strategy === 'roman' && (!bands || ![bands.upper, bands.middle, bands.lower].every(validPrice)))) {
      return reply(400, { error: 'invalid_entry_observation' });
    }
    const details = { rangeLow, rangeHigh, anchorAt, targetPrice,
      ...(data.strategy === 'weekly' ? { previousPrice, previousAt, targetBand } : { bands: { upper: bands.upper, middle: bands.middle, lower: bands.lower } }) };
    const serialized = JSON.stringify(details);
    const prior = sql.exec('SELECT details FROM position_observations WHERE position_id = ? AND strategy = ?', data.id, data.strategy).toArray()[0];
    if (prior && prior.details !== serialized) return reply(409, { error: 'entry_observation_is_fixed' });
    sql.exec('INSERT OR IGNORE INTO position_observations (position_id, strategy, details) VALUES (?, ?, ?)', data.id, data.strategy, serialized);
    return reply(200, state());
  }
  if (data.action === 'close' && idPattern.test(data.id ?? '')) {
    const found = sql.exec('SELECT 1 FROM positions WHERE id = ?', data.id).toArray().length;
    if (!found) return reply(404, { error: 'position_not_found' });
    sql.exec('UPDATE positions SET closed = ? WHERE id = ? AND closed IS NULL', new Date().toISOString(), data.id);
    return reply(200, state());
  }
  return reply(400, { error: 'invalid_action' });
}
