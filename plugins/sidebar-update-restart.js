const entry = [...document.scripts].findLast(script =>
  script.type === 'module' && script.src.startsWith(location.origin + '/assets/')
);
const modules = (await import(entry.src)).__webpack_require__.c;
const selector = [
  '#app-shell-sidebar button[aria-label]:has(.bg-accent-solid.text-accent-solid)',
  '#app-shell-sidebar aside[class~="@container/sidebar-update"] button[aria-label]:is(.flex-1, .w-full)',
].join(', ');
let unsubscribe;
let timer;
let installing = false;

function clear() {
  clearTimeout(timer);
  unsubscribe?.();
  unsubscribe = undefined;
  installing = false;
}

function stateChanged({ lifecycleState }) {
  if (lifecycleState === 'installing') {
    if (installing) return;
    installing = true;
    clearTimeout(timer);
    window.__launcherUpdate?.('installing');
  } else if (installing) {
    clear();
    window.__launcherUpdate?.('settled');
  }
}

function clicked(event) {
  if (installing || !event.isTrusted || !(event.target instanceof Element)) return;
  const button = event.target.closest(selector);
  if (!button || button.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]')) return;
  const subscribe = modules.Jax8?.exports?.N;
  if (typeof subscribe !== 'function') return;
  clear();
  // 原生按钮负责确认和安装。只有确认后进入 installing 才通知常驻启动器。
  timer = setTimeout(clear, 5 * 60_000);
  unsubscribe = subscribe(stateChanged);
}

window.addEventListener('click', clicked, { capture: true, passive: true });
onDispose(() => {
  window.removeEventListener('click', clicked, true);
  clear();
});
