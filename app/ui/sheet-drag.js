const START_PX = 8;
const FLICK = 0.6;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';

let drag = null;
const dragged = new WeakSet();

export function closedByDrag(el) { return el ? dragged.delete(el) : false; }

function grabArea(sheet, event) {
  const head = sheet.querySelector('.chat-sheet__head');
  const bottom = head ? head.getBoundingClientRect().bottom : sheet.getBoundingClientRect().top + 56;
  return event.clientY <= bottom;
}

export function dragStart(event) {
  if (event.button > 0 || drag) return;
  const sheet = event.target?.closest?.('.chat-sheet');
  if (!sheet || !grabArea(sheet, event)) return;
  if (event.target.closest('input, textarea, select')) return;
  drag = { sheet, id: event.pointerId, y0: event.clientY, dy: 0, t: event.timeStamp, v: 0, moving: false, anim: null, fade: null };
}

export function dragMove(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const dy = Math.max(0, event.clientY - drag.y0);
  if (!drag.moving) {
    if (dy < START_PX) {
      if (event.clientY - drag.y0 < -START_PX) drag = null;
      return;
    }
    drag.moving = true;
    drag.sheet.setPointerCapture?.(event.pointerId);
    drag.anim = drag.sheet.animate([{ transform: 'none' }], { duration: 1, fill: 'forwards' });
    drag.fade = drag.sheet.previousElementSibling?.matches('.chat-sheet-backdrop')
      ? drag.sheet.previousElementSibling.animate([{ opacity: 1 }], { duration: 1, fill: 'forwards' })
      : null;
  }
  const dt = Math.max(1, event.timeStamp - drag.t);
  drag.v = (dy - drag.dy) / dt;
  drag.dy = dy;
  drag.t = event.timeStamp;
  const h = drag.sheet.getBoundingClientRect().height || 1;
  drag.anim.effect.setKeyframes([{ transform: `translateY(${dy}px)` }]);
  drag.fade?.effect.setKeyframes([{ opacity: Math.max(0, 1 - dy / h) }]);
  event.preventDefault();
}

export function dragEnd(event) {
  if (!drag || event.pointerId !== drag.id) return;
  const { sheet, dy, v, moving, anim, fade } = drag;
  drag = null;
  if (!moving) return;
  const h = sheet.getBoundingClientRect().height || 1;
  const close = event.type !== 'pointercancel' && (dy > h / 3 || (v > FLICK && dy > 24));
  const timing = { duration: close ? 200 : 260, easing: close ? 'cubic-bezier(0.3, 0, 0.8, 0.15)' : EASE, fill: 'forwards' };
  const to = close ? `translateY(${h}px)` : 'none';
  const slide = sheet.animate([{ transform: `translateY(${dy}px)` }, { transform: to }], timing);
  fade?.cancel();
  const backdrop = sheet.previousElementSibling?.matches('.chat-sheet-backdrop') ? sheet.previousElementSibling : null;
  backdrop?.animate([{ opacity: Math.max(0, 1 - dy / h) }, { opacity: close ? 0 : 1 }], timing);
  anim.cancel();
  slide.finished.then(() => {
    if (!close) { slide.cancel(); return; }
    dragged.add(sheet);
    backdrop?.click();
  }).catch(() => {});
}
