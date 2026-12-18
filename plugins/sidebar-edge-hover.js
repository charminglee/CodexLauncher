(() => {
  const edgeWidthPx = 50;
  const fallbackHeaderHeightPx = 110;
  const trigger = 'button[data-app-shell-sidebar-trigger][aria-controls="app-shell-sidebar"]';
  const controller = new AbortController();
  const options = { capture: true, passive: true, signal: controller.signal };
  let hovered = null;

  function leave() {
    if (!hovered) return;
    hovered.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, pointerType: 'mouse' }));
    hovered = null;
  }

  function move(event) {
    if (event.pointerType !== 'mouse') return;
    if (hovered && event.target instanceof Node && hovered.contains(event.target)) {
      // 进入真实按钮后，交由按钮自身的移出事件结束悬停。
      hovered = null;
      return;
    }
    if (event.buttons || event.clientX < 0 || event.clientX * window.devicePixelRatio >= edgeWidthPx) {
      leave();
      return;
    }
    if (!(event.target instanceof Element)) return;
    const frame = event.target.closest('[data-app-shell-sidebar-open="false"]');
    const header = frame?.querySelector('[data-app-shell-titlebar]');
    if (!frame || event.clientY < (header?.getBoundingClientRect().bottom || fallbackHeaderHeightPx / window.devicePixelRatio)) {
      leave();
      return;
    }
    if (hovered?.isConnected || event.target.closest(trigger + ', [data-app-shell-floating-left-panel]')) return;

    const button = frame.querySelector(trigger + '[aria-expanded="false"]:enabled');
    if (!button?.checkVisibility() || button.closest('[inert]')) return;
    hovered = button;
    // React 从冒泡的 pointerover / pointerout 派发 onPointerEnter / onPointerLeave。
    button.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
  }

  window.addEventListener('pointermove', move, options);
  window.addEventListener('pointercancel', leave, options);
  window.addEventListener('blur', leave, { signal: controller.signal });
  document.documentElement.addEventListener('pointerleave', leave, { signal: controller.signal });
  if (typeof onDispose === 'function') onDispose(() => {
    controller.abort();
    leave();
  });
})();
