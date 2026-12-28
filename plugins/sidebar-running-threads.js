const entry = [...document.scripts].findLast(script =>
  script.type === 'module' && script.src.startsWith(location.origin + '/assets/')
);
const modules = (await import(entry.src)).__webpack_require__.c;
const selector = '[data-app-action-sidebar-scroll]';
const storageKey = 'CodexLauncher.runningThreads.collapsed';
const mounts = new Map();
let collapsedState;
let runningKeys;

const style = document.createElement('style');
style.textContent = `
  .launcher-running-threads:empty { display: none; }
  .launcher-running-threads {
    position: sticky;
    top: 0;
    z-index: 5;
    padding-block: 4px;
    margin-block: -4px;
    background: var(--app-shell-sidebar-popover-background, var(--color-token-main-surface-primary, Canvas));
  }
  .launcher-running-list {
    max-height: min(30vh, calc(5 * var(--height-token-row)));
    overflow-y: auto;
  }
`;
document.head.append(style);

const rowOptions = {
  locationId: 'launcher-running',
  canPin: true,
  floatStatusIconsEnd: true,
  hideTimestamp: true,
  showPinActionOnHover: true,
};

function RunningSection({ label }) {
  const { createElement, useMemo } = modules.PsLZ.exports;
  const Section = modules.w3cH.exports.R;
  const Toggle = modules.beOM.exports.v;
  const Disclosure = modules.zJbv.exports._;
  const ThreadList = modules.rB42.exports.y;
  const signals = modules.KQsa.exports;
  const scope = signals.g(modules.K9HU.exports.u);
  const threadKeys = signals.y(runningKeys);
  const collapsed = signals.y(collapsedState);
  const list = useMemo(() => createElement(ThreadList, {
    threadKeys, ariaLabel: label, rowOptions, className: 'launcher-running-list',
  }), [threadKeys, label]);
  if (!threadKeys.length) return null;
  const toggle = createElement(Toggle, {
    collapsed,
    showCollapsedChevron: true,
    onToggle() {
      scope.set(collapsedState, !collapsed);
      localStorage.setItem(storageKey, String(!collapsed));
    },
  }, `${label} ${threadKeys.length}`);
  const title = createElement('h2', { className: 'flex min-w-0 flex-1' }, toggle);
  // 走原生折叠控件的保留挂载路径，展开时无需重新连接每行的订阅。
  const content = createElement(Disclosure, {
    expanded: !collapsed,
    keepMounted: true,
    animateContentResize: false,
    contentSpacing: 'none',
  }, list);
  return createElement('section', {
    ...modules.vIaS.exports.r.sidebarSection({ collapsed, heading: label }),
    className: 'relative px-row-x',
  }, createElement(Section, { title }, content));
}

function render(scroll, root) {
  const { createElement } = modules.PsLZ.exports;
  const label = (document.documentElement.lang || navigator.language).startsWith('zh') ? '运行中' : 'Running';
  let tree = createElement(RunningSection, { label });

  // 原生列表依赖侧栏的会话、路由和菜单上下文。新根复用当前已提交的 Provider 值。
  const key = Object.keys(scroll).find(name => name.startsWith('__reactFiber$'));
  let fiber = scroll[key];
  if (!fiber) return;
  let top = fiber;
  while (top.return) top = top.return;
  if (top.stateNode?.current !== top && fiber.alternate) fiber = fiber.alternate;
  for (; fiber; fiber = fiber.return) {
    if (fiber.tag === 10) tree = createElement(fiber.type, { value: fiber.memoizedProps.value }, tree);
  }
  root.render(tree);
}

function unmount(scroll, { root, host }) {
  root.unmount();
  host.remove();
  mounts.delete(scroll);
}

function refresh() {
  for (const [scroll, mount] of mounts) {
    if (!scroll.isConnected || !mount.host.isConnected) unmount(scroll, mount);
  }
  for (const scroll of document.querySelectorAll(selector)) {
    const container = scroll.firstElementChild;
    if (!container) continue;
    if (!mounts.has(scroll)) {
      // 与原生分组共用运行计数的判定，折叠项目中的会话也包含在内。
      const signals = modules.KQsa.exports;
      const sidebar = modules.OLp1.exports;
      const keys = modules.v4ZZ.exports.b;
      const app = modules.K9HU.exports.u;
      collapsedState ??= signals.L(app, localStorage.getItem(storageKey) === 'true');
      runningKeys ??= signals.u(app, ({ get }) =>
        get(keys).allSidebarThreadKeys.filter(key => sidebar.i(get, key) === 'active'),
        { isEqual: modules.qDMZ.exports.v },
      );
      const host = document.createElement('div');
      host.className = 'launcher-running-threads';
      const nav = container.querySelector(':scope > [data-sidebar-primary-navigation]');
      if (nav) nav.after(host);
      else container.prepend(host);
      const root = modules.V69c.exports.createRoot(host, { identifierPrefix: 'launcher-running-' });
      mounts.set(scroll, { root, host });
    }
    render(scroll, mounts.get(scroll).root);
  }
}

const observer = new MutationObserver(records => {
  if ([...mounts.values()].some(({ host }) => !host.isConnected) || records.some(record => {
    if (record.target.closest('.launcher-running-threads')) return false;
    if (record.type === 'attributes') return true;
    if (record.target.matches(selector)) return true;
    return [...record.addedNodes].some(node =>
      node.nodeType === 1 && (node.matches(selector) || node.querySelector(selector))
    );
  })) refresh();
});
observer.observe(document.documentElement, {
  subtree: true, childList: true,
  attributeFilter: ['data-app-action-sidebar-thread-active', 'data-app-shell-sidebar-open', 'lang'],
});
onDispose(() => {
  observer.disconnect();
  for (const [scroll, mount] of mounts) unmount(scroll, mount);
  style.remove();
});
refresh();
