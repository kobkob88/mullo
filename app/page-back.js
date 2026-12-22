import { isIphoneApp } from './core/edge-swipe.js';
import { installEdgeSwipe, installPageBack, onPageLeft } from './events.js';

const link = document.querySelector('[data-page-back]');

function goBack() {
  const toApp = () => location.replace(link.href);
  if (location.hash !== '#from-app' || history.length < 2) { toApp(); return; }
  const stuck = setTimeout(toApp, 1500);
  onPageLeft(() => clearTimeout(stuck));
  history.back();
}

installPageBack(link, goBack);
if (isIphoneApp()) installEdgeSwipe(goBack);
