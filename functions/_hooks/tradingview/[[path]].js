import receiver from '../../../_workers/tradingview.mjs';

export async function onRequest({ request, env }) {
  return receiver.fetch(request, env);
}
