import { disk } from './disk.js';
import { emit } from './bus.js';

const KEY = (userId) => `echo:photo:${userId}`;
const AT = (userId) => `echo:photo-at:${userId}`;
export const PHOTO_PX = 256;
const MAX_INPUT_BYTES = 25 * 1024 * 1024;

export function photoFor(userId) {
  if (!userId) return null;
  const v = disk.get(KEY(userId), null);
  return typeof v === 'string' && v.startsWith('data:image/jpeg;base64,') ? v : null;
}

export function centreSquare(w, h) {
  const side = Math.min(w, h);
  return [Math.round((w - side) / 2), Math.round((h - side) / 2), side];
}

export async function shrinkPhoto(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('That isn\'t a photo.');
  if (file.size > MAX_INPUT_BYTES) throw new Error('That photo is too big. Pick a smaller one.');
  let bitmap;
  try { bitmap = await createImageBitmap(file); } catch { throw new Error('That photo couldn\'t be opened.'); }
  const [sx, sy, side] = centreSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = PHOTO_PX;
  canvas.height = PHOTO_PX;
  canvas.getContext('2d').drawImage(bitmap, sx, sy, side, side, 0, 0, PHOTO_PX, PHOTO_PX);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.85);
}

const isPhoto = (v) => String(v).startsWith('data:image/jpeg;base64,');

export function photoAt(userId) {
  if (!userId) return null;
  const v = disk.get(AT(userId), null);
  return typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;
}

export const OLD_PHOTO_AT = '1970-01-01T00:00:00.001Z';
export function stampOldPhoto(userId) {
  if (!userId || photoAt(userId) || !photoFor(userId)) return false;
  disk.set(AT(userId), OLD_PHOTO_AT);
  return true;
}

export function savePhoto(userId, dataUrl) {
  if (!userId || !isPhoto(dataUrl)) return;
  disk.set(KEY(userId), dataUrl);
  disk.set(AT(userId), new Date().toISOString());
  emit('photo', userId);
}

export function removePhoto(userId) {
  if (!userId) return;
  disk.remove(KEY(userId));
  disk.set(AT(userId), new Date().toISOString());
  emit('photo', userId);
}

export function takePhotoFromAccount(userId, dataUrl, at) {
  if (!userId || !Number.isFinite(Date.parse(at))) return false;
  if (dataUrl == null) disk.remove(KEY(userId));
  else if (isPhoto(dataUrl)) disk.set(KEY(userId), dataUrl);
  else return false;
  disk.set(AT(userId), at);
  emit('photo', userId);
  return true;
}
