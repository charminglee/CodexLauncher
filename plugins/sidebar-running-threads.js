const entry = [...document.scripts].findLast(script =>
  script.type === 'module' && script.src.startsWith(location.origin + '/assets/')
);
const modules = (await import(entry.src)).__webpack_require__.c;
const selector = '[data-app-action-sidebar-scroll]';
const mounts = new Map();
let groups;

const style = document.createElement('style');
style.textContent = `
  .launcher-running-threads:empty { display: none; }
  .launcher-running-threads {
    position: sticky;
    top: 0;
    z-index: 5;
    padding-block: 4px;
    margin-block: -4px;
  }
  /* 让滚过置顶分组下沿的原生内容逐步裁掉，保留侧栏本身的背景。 */
  @keyframes launcher-sidebar-clip {
    from { clip-path: inset(0); }
    to { clip-path: inset(100% 0 0); }
  }
  .launcher-running-threads:not(:empty) ~ .contents > * {
    animation: launcher-sidebar-clip linear forwards;
    animation-timeline: view(block var(--launcher-sticky-height, 0px) 0px);
    animation-range: exit-crossing 0% exit-crossing 100%;
  }
  .launcher-running-list {
    max-height: min(30vh, calc(5 * var(--height-token-row)));
    overflow-y: auto;
  }
`;
document.head.append(style);

function createGroup(id, zh, en, matches) {
  const signals = modules.KQsa.exports;
  const app = modules.K9HU.exports.u;
  const keys = modules.v4ZZ.exports.b;
  const storageKey = `CodexLauncher.${id}Threads.collapsed`;
  return {
    id, zh, en, storageKey,
    collapsedState: signals.L(app, localStorage.getItem(storageKey) === 'true'),
    filteredKeys: signals.u(app, ({ get }) =>
      get(keys).allSidebarThreadKeys.filter(key => matches(get, key)),
      { isEqual: modules.qDMZ.exports.v },
    ),
    rowOptions: {
      locationId: `launcher-${id}`,
      canPin: true,
      floatStatusIconsEnd: true,
      hideTimestamp: true,
      showPinActionOnHover: true,
    },
  };
}

function ThreadSection({ group, label }) {
  const { filteredKeys, collapsedState, storageKey, rowOptions } = group;
  const { createElement, useMemo } = modules.PsLZ.exports;
  const Section = modules.w3cH.exports.R;
  const Toggle = modules.beOM.exports.v;
  const Disclosure = modules.zJbv.exports._;
  const ThreadList = modules.rB42.exports.y;
  const signals = modules.KQsa.exports;
  const scope = signals.g(modules.K9HU.exports.u);
  const threadKeys = signals.y(filteredKeys);
  const collapsed = signals.y(collapsedState);
  const list = useMemo(() => createElement(ThreadList, {
    threadKeys, ariaLabel: label, rowOptions, className: 'launcher-running-list',
  }), [threadKeys, label, rowOptions]);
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
  const chinese = (document.documentElement.lang || navigator.language).startsWith('zh');
  let tree = groups.map(group => createElement(ThreadSection, {
    key: group.id, group, label: chinese ? group.zh : group.en,
  }));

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

function unmount(scroll, { root, host, resize }) {
  resize.disconnect();
  scroll.style.removeProperty('--launcher-sticky-height');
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
      // 沿用原生分组的计数规则，未读标记独立于运行状态。
      const sidebar = modules.OLp1.exports;
      groups ??= [
        createGroup('running', '运行中', 'Running', (get, key) => sidebar.i(get, key) === 'active'),
        createGroup('unread', '未读', 'Unread', sidebar.g),
      ];
      const host = document.createElement('div');
      host.className = 'launcher-running-threads';
      const nav = container.querySelector(':scope > [data-sidebar-primary-navigation]');
      if (nav) nav.after(host);
      else container.prepend(host);
      const root = modules.V69c.exports.createRoot(host, { identifierPrefix: 'launcher-running-' });
      const resize = new ResizeObserver(([entry]) => {
        scroll.style.setProperty('--launcher-sticky-height', `${entry.borderBoxSize[0].blockSize}px`);
      });
      resize.observe(host, { box: 'border-box' });
      mounts.set(scroll, { root, host, resize });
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
