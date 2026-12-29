const entry = [...document.scripts].findLast(script =>
  script.type === 'module' && script.src.startsWith(location.origin + '/assets/')
);
const modules = (await import(entry.src)).__webpack_require__.c;
const selector = [
  '#app-shell-sidebar span[title] > button.sidebar-item[aria-label]:has(> .bg-accent-solid)',
  '#app-shell-sidebar aside[class~="@container/sidebar-update"] button.flex-1[aria-label]',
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
  clear();
  // 原生按钮负责确认和安装。只有确认后进入 installing 才通知常驻启动器。
  timer = setTimeout(clear, 5 * 60_000);
  unsubscribe = modules.Jax8.exports.N(stateChanged);
}

window.addEventListener('click', clicked, { capture: true, passive: true });
onDispose(() => {
  window.removeEventListener('click', clicked, true);
  clear();
});
