import { layerOpen, stepBack } from './back-layer.js';
import { parseRoute, previousHash } from './router.js';

export function isTabScreen(hash) {
  const { screen, params } = parseRoute(hash);
  if (screen === 'library') return !params.thread;
  if (screen === 'actions') return !params.focus;
  return screen === 'search' && params.mode === 'ask' && !params.morning && !params.wrapup && !params.waiting;
}

export function backKind({ hash, layer, previous }) {
  if (layer) return 'layer';
  if (isTabScreen(hash)) return 'none';
  if (/^#\/settings$/.test(hash)) return 'settings';
  return previous != null ? 'back' : 'own';
}

export function swipeBack({ closeSettings, go }) {
  const kind = backKind({ hash: location.hash, layer: layerOpen(), previous: previousHash() });
  if (kind === 'layer') history.back();
  else if (kind === 'settings') closeSettings();
  else if (kind === 'back') stepBack();
  else if (kind === 'own') {
    const out = document.querySelector('#view a.back, #view .wrapup__back, #view .adm-bar__exit');
    go(out?.getAttribute('href') ?? '#/library');
  }
}
