export default `<!doctype html>
<html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><title>日経225 保有登録</title>
<style>
:root{font:16px system-ui,sans-serif;color:#192d37;background:#edf2f3}body{margin:0}main{max-width:560px;margin:auto;padding:24px 16px 40px}h1{font-size:1.65rem;margin:0 0 18px}h2{font-size:1.1rem;margin:0 0 12px}section{background:white;border:1px solid #dce5e6;border-radius:12px;padding:16px;margin-bottom:14px}label{display:block;margin:10px 0;color:#324852}input,textarea,select,button{font:inherit;padding:10px;box-sizing:border-box;border:1px solid #a9bdc3;border-radius:7px}input,textarea,select{width:100%;margin-top:4px}button{background:#145c55;color:white;border:0;font-weight:600;cursor:pointer}button[disabled]{opacity:.55}button.secondary{color:#21434b;background:#e4eff0}.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}.trade{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:10px 0;border-top:1px solid #edf2f3}.trade small{display:block;color:#49616b}.status{min-height:1.4em;overflow-wrap:anywhere;color:#21434b}fieldset{border:1px solid #dce5e6;border-radius:8px;margin:10px 0;padding:0 10px}[hidden]{display:none!important}
</style>
<main><h1>日経225 保有登録</h1>
<section id="login" hidden><p>専用のフォームURLから開いてください。</p></section>
<p class="status" id="message" role="status"></p>
<div id="content" hidden>
<section><h2 id="state"></h2><div id="positions"></div><button id="flat" type="button" class="secondary" hidden>保有なしを登録</button></section>
<section><h2>約定を登録</h2><form id="open">
<div class="row"><label>方向<select name="side"><option value="long">ロング</option><option value="short">ショート</option></select></label><label>建値<input name="entry" type="number" inputmode="decimal" step="any" min="0.01" required></label></div>
<label>取引商品・限月<input name="product" placeholder="例：日経225マイクロ 3月限" maxlength="80" required></label>
<label>約定日時（JST）<input name="time" type="datetime-local" required></label>
<label>採用戦略<select name="strategy"><option value="roman">ロマン線</option><option value="weekly">週足σ</option><option value="both">複合</option></select></label>
<div id="setups"></div>
<label>設定済みの損切価格<input name="stop" type="number" inputmode="decimal" step="any" min="0.01" required></label>
<label>自由メモ（任意）<textarea name="memo" maxlength="1000" rows="2"></textarea></label>
<button>約定を登録</button></form></section>
<button type="button" class="secondary" id="logout">ログアウト</button>
</div></main><script>
const byId = id => document.getElementById(id);
const form = byId('open');
const labels = { roman: 'ロマン線', weekly: '週足σ' };
const errors = { setup_required:'スマホのセットアップが必要です。', invalid_setup_link:'セットアップリンクの有効期限が切れたか、すでに使われています。', invalid_trade:'入力値と約定日時を確認してください。', close_registered_positions_first:'登録済みの保有を先に決済登録してください。' };
const setup = new URLSearchParams(location.hash.slice(1)).get('setup');
let busy = false;
let pending;
const result = text => { byId('message').textContent = text; };
function lock(value) { busy = value; document.querySelectorAll('button').forEach(button => button.disabled = value); }
async function request(payload) {
  const response = await fetch('/_hooks/tradingview/positions/api', {
    cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    method: payload ? 'POST' : 'GET', body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json();
  if (!response.ok) throw Error(errors[data.error] || '処理を確認できませんでした。');
  return data;
}
function display(data) {
  byId('login').hidden = true;
  byId('content').hidden = false;
  byId('state').textContent = { holding:'保有中', flat:'保有なし', unknown:'保有状態は未登録' }[data.mode];
  byId('flat').hidden = data.mode !== 'unknown';
  const rows = data.positions.map(trade => {
    const row = document.createElement('div');
    row.className = 'trade';
    const text = document.createElement('div');
    text.textContent = (trade.side === 'long' ? 'ロング ' : 'ショート ') + trade.entry.toLocaleString('ja-JP');
    const details = document.createElement('small');
    details.textContent = trade.product + ' · ' + new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'short'}).format(new Date(trade.openedAt));
    text.append(details);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = '全決済';
    button.onclick = () => {
      if (confirm(text.firstChild.textContent + ' の全決済を登録しますか？')) update({action:'close',id:trade.id}, '全決済を登録しました。');
    };
    row.append(text, button);
    return row;
  });
  byId('positions').replaceChildren(...rows);
}
async function update(payload, message) {
  if (busy) return false;
  lock(true);
  try {
    const data = await request(payload);
    display(data);
    result(data.alreadyClosed ? 'この約定は登録済みで、全決済されています。' : message);
    return true;
  } catch (error) { result(error.message); return false; }
  finally { lock(false); }
}
function setTime() { form.elements.time.value = new Date(Date.now() + 32400000).toISOString().slice(0,16); }
function fields() {
  const chosen = form.elements.strategy.value;
  document.querySelectorAll('#setups fieldset').forEach(node => {
    node.hidden = chosen !== 'both' && chosen !== node.dataset.strategy;
    node.disabled = node.hidden;
    if (node.dataset.strategy === 'weekly') {
      for (const name of ['anchor','target']) {
        const input = form.elements['weekly_' + name];
        input.required = chosen !== 'both';
        input.placeholder = chosen === 'both' ? '空欄ならロマン線と同じ' : '';
      }
    }
  });
}
for (const [kind, label] of Object.entries(labels)) {
  const group = document.createElement('fieldset');
  group.dataset.strategy = kind;
  group.innerHTML = '<legend>' + label + '</legend><label>仕掛けの根拠<input name="' + kind + '_reason" maxlength="100" required placeholder="' + (kind === 'roman' ? '例：下ロマンタッチ' : '例：中央線タッチ') + '"></label><div class="row"><label>根拠の高値・安値<input name="' + kind + '_anchor" required type="number" step="any" min="0.01" inputmode="decimal"></label><label>利確目標の高値・安値<input name="' + kind + '_target" required type="number" step="any" min="0.01" inputmode="decimal"></label></div>';
  byId('setups').append(group);
}
fields(); setTime();
form.elements.strategy.onchange = fields;
form.elements.product.value = sessionStorage.getItem('positions-product') || '';
form.onsubmit = async event => {
  event.preventDefault();
  const data = new FormData(form);
  const strategy = data.get('strategy');
  const setups = {};
  for (const kind of (strategy === 'both' ? ['roman','weekly'] : [strategy])) {
    const price = name => Number(data.get(kind+'_'+name) || (kind === 'weekly' && strategy === 'both' ? data.get('roman_'+name) : ''));
    setups[kind] = {reason:data.get(kind+'_reason'),anchor:price('anchor'),target:price('target')};
  }
  const input = {action:'open',side:data.get('side'),product:data.get('product'),openedAt:data.get('time')+':00+09:00',
    strategy,entry:Number(data.get('entry')),stop:Number(data.get('stop')),memo:data.get('memo'),setups};
  const signature = JSON.stringify(input);
  if (pending?.signature !== signature) pending = {signature,id:crypto.randomUUID()};
  if (await update({...input,transactionId:pending.id}, '約定を登録しました。')) {
    pending = undefined;
    const product = form.elements.product.value;
    sessionStorage.setItem('positions-product',product);
    form.reset(); fields(); setTime(); form.elements.product.value = product;
  }
};
byId('flat').onclick = () => update({action:'confirm-flat'},'保有なしを登録しました。');
async function sessionAction(action, payload) {
  const response = await fetch('/_hooks/tradingview/positions/session/' + action, {
    method:'POST', cache:'no-store', headers:{'Content-Type':'application/json'},
    body:JSON.stringify(payload ?? {}),
  });
  if (!response.ok) {
    const data = await response.json();
    throw Error(errors[data.error] || 'セットアップを確認できませんでした。');
  }
}
byId('logout').onclick = async () => {
  try { await sessionAction('logout'); location.replace('/_hooks/tradingview/positions'); }
  catch (error) { result(error.message); }
};
async function initialize() {
  try {
    if (setup) {
      await sessionAction('redeem',{key:setup});
      history.replaceState(null,'',location.pathname);
    }
    display(await request());
  } catch (error) {
    byId('login').hidden = false;
    result(error.message);
  }
}
initialize();
</script></html>`;
