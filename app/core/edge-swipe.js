export const EDGE_PX = 24;
export const GO_PX = 70;
const SLOP_PX = 10;
const SLOPE = 0.6;

export function isIphoneApp(native = globalThis.MulloNative) {
  return typeof native?.recordingStarted === 'function' && typeof native?.setProKey !== 'function';
}

export function keepsTouch(target, styleOf = globalThis.getComputedStyle) {
  for (let el = target; el?.parentElement; el = el.parentElement) {
    if (el.matches?.('input[type="range"], audio')) return true;
    if (el.scrollLeft && el.scrollWidth > el.clientWidth && /auto|scroll/.test(styleOf?.(el)?.overflowX ?? '')) return true;
  }
  return false;
}

const dragging = () => Boolean(globalThis.document?.documentElement?.dataset?.dragging);

export function edgeSwipe() {
  let from = null;
  const moved = (event) => {
    const touch = event.changedTouches[0];
    return { dx: touch.clientX - from.x, dy: Math.abs(touch.clientY - from.y) };
  };
  return {
    start(event) {
      const touch = event.touches[0];
      from = event.touches.length === 1 && touch.clientX <= EDGE_PX && !keepsTouch(event.target)
        ? { x: touch.clientX, y: touch.clientY, sideways: false } : null;
    },
    move(event) {
      if (!from || from.sideways) return;
      const { dx, dy } = moved(event);
      if (Math.hypot(dx, dy) < SLOP_PX) return;
      if (dx > 0 && dy <= dx * SLOPE) from.sideways = true; else from = null;
    },
    end(event) {
      if (!from) return false;
      const { dx, dy } = moved(event);
      from = null;
      return dx >= GO_PX && dy <= dx * SLOPE && !dragging();
    },
    cancel() { from = null; },
  };
}
