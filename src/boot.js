// Web entry point: checks the browser has what the editor needs before loading
// it, then sets up the offline cache and storage. Feature checks, not the user
// agent, so any browser with WebGPU and WebGL2 on OffscreenCanvas passes.

const INSTALL_HINT_KEY = 'installHintDismissed';

function supported() {
  if (!('gpu' in navigator)) return false; // WebGPU, for depth (iOS 26 / Safari 26 and later)
  try {
    return !!new OffscreenCanvas(1, 1).getContext('webgl2'); // the renderers
  } catch {
    return false;
  }
}

function showUnsupported() {
  document.getElementById('app').hidden = true;
  document.getElementById('unsupported').hidden = false;
}

const params = new URLSearchParams(location.search);
// ?skip-check opens the editor anyway (development only: depth won't work).
if (!supported() && !params.has('skip-check')) {
  showUnsupported();
} else {
  await import('./renderer.js');
  setUpOffline();
  setUpInstallHint();
}

function setUpOffline() {
  // The service worker only exists in the built site (dist-web), never in development.
  if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(location.hostname) || params.has('sw')) {
    navigator.serviceWorker?.register(new URL('../sw.js', import.meta.url), { scope: new URL('../', import.meta.url).pathname }).catch((err) => {
      console.warn('Offline support unavailable:', err);
    });
  }
  // Safari clears data for sites that haven't been visited in a while; asking
  // to persist (granted automatically once installed) keeps presets and models.
  navigator.storage?.persist?.().catch(() => {});
}

function setUpInstallHint() {
  const banner = document.getElementById('install-hint');
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  const phone = matchMedia('(pointer: coarse)').matches;
  if (!banner || standalone || !phone || localStorage.getItem(INSTALL_HINT_KEY)) return;
  banner.hidden = false;
  document.getElementById('install-hint-close').addEventListener('click', () => {
    banner.hidden = true;
    localStorage.setItem(INSTALL_HINT_KEY, '1');
  });
}
