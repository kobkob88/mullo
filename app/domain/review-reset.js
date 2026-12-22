import { account } from '../core/account.js';
import { db } from '../core/db.js';
import { link, forgetAccountCopy } from '../core/cloud-sync.js';
import { emit } from '../core/bus.js';

export const deviceIsTheirs = (userId, linked) => Boolean(userId && linked?.userId === userId);

export async function resetBeforeSignOut(workerUrl) {
  const acct = account();
  const user = acct.user();
  if (!user || !acct.isReviewAccount()) return { reset: false, erased: false };
  let erased = false;
  if (deviceIsTheirs(user.id, link())) {
    forgetAccountCopy();
    await db.eraseLocal();
    emit('changed', { table: null });
    erased = true;
  }
  const reset = await acct.resetReview(workerUrl);
  return { reset, erased };
}
