import { mulloAccount } from '../core/account.js';
import { storeKind, storeBuy, storeCurrent, storeRestore, storeAcknowledge } from '../core/native.js';

let server = null;
let account = () => mulloAccount();
export function useStore(url, { signedIn } = {}) {
  server = url || null;
  if (signedIn) account = signedIn;
}
export const storeReady = () => Boolean(server) && storeKind() !== null && Boolean(account().user());

const send = (path, body) => account().server(server, path, body);

async function claimOne(item) {
  if (storeKind() === 'apple') return send('/api/billing/apple', { transaction_id: String(item.id), ...(item.jws ? { jws: item.jws } : {}) });
  const res = await send('/api/billing/google', { receipt: item.receipt, signature: item.signature });
  if (res?.acknowledge) {
    let token = null;
    try { token = JSON.parse(item.receipt).purchaseToken; } catch {  }
    if (token) await storeAcknowledge(token);
  }
  return res;
}

async function claim(answer) {
  const items = (storeKind() === 'apple' ? (answer?.ids ?? []).map((id) => ({ id, jws: answer.jws?.[id] ?? null })) : answer?.purchases) ?? [];
  let claimed = 0;
  let problem = null;
  for (const item of items) {
    try {
      await claimOne(item);
      claimed += 1;
    } catch (err) {
      problem ??= err;
    }
  }
  if (problem && !claimed) throw problem;
  return claimed;
}

export async function buyPlan(plan = 'pro') {
  if (!storeReady()) throw new Error('Sign in first.');
  const res = await storeBuy(account().user().id, plan);
  if (res.error) throw new Error(res.error);
  if (res.cancelled) return 'cancelled';
  if (res.pending) return 'pending';
  await claim(storeKind() === 'apple' ? { ids: [res.transactionId], jws: { [res.transactionId]: res.jws } } : res);
  return 'bought';
}

export async function restorePlan() {
  if (!storeReady()) throw new Error('Sign in first.');
  const res = await storeRestore();
  if (res.error) throw new Error(res.error);
  return claim(res);
}

export async function claimQuietly() {
  if (!storeReady()) return 0;
  const res = await storeCurrent();
  return res.error ? 0 : claim(res).catch(() => 0);
}
