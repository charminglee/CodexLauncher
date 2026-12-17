/*
MIT License

Copyright (c) 2026 BigPizzaV3

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

(() => {
  const id = 'rainbow-context-bar-local';
  const hostSelector = 'span[role="img"]:is([aria-label^="Context usage" i], [aria-label^="上下文用量"])';
  const selector = `:is([data-composer-trailing-controls], [data-composer-surface-overflow]) ${hostSelector}`;
  const marker = `[data-codex-plus-ext="${id}"][data-rainbow-part="meter"]`;
  const target = `span[role="img"]:has(> ${marker})`;
  const width = 64;
  const meters = new Map();
  const style = document.createElement('style');
  style.id = `codex-plus-ext-${id}-style`;
  style.setAttribute('data-codex-plus-ext', id);
  style.textContent = `
    [data-composer-trailing-controls] span:has(> span[role="img"] > ${marker}) {
      container: rainbow-meter / inline-size;
      width: ${width + 32}px;
      min-width: 16px;
      flex-shrink: 1 !important;
    }
    ${target} {
      width: ${width + 32}px !important;
      min-width: 0;
      height: 16px;
      flex-shrink: 0;
    }
    [data-composer-trailing-controls] ${target} { max-width: 100%; }
    ${target} > svg { display: none !important; }
    ${marker} {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      width: 100%;
      height: 16px;
      pointer-events: none;
    }
    ${marker} [data-rainbow-part="track"] {
      display: block;
      flex: 1 1 0;
      min-width: 0;
      height: 6px;
      overflow: hidden;
      border-radius: 3px;
      background: var(--codex-plus-border, rgba(128, 128, 128, 0.25));
    }
    ${marker} [data-rainbow-part="fill"] {
      display: block;
      height: 100%;
      border-radius: inherit;
      background: linear-gradient(90deg, #f2545b 0%, #ffad42 18%, #f2d64b 35%, #4fca83 52%, #43b9e8 69%, #7779ed 85%, #d66bd9 100%);
      transition: width 180ms ease;
    }
    ${marker} [data-rainbow-part="label"] {
      display: block;
      min-width: 26px;
      flex: none;
      text-align: right;
      font-size: 10px;
      line-height: 16px;
      font-variant-numeric: tabular-nums;
      color: inherit;
      white-space: nowrap;
      letter-spacing: 0;
    }
    @container rainbow-meter (width < 56px) {
      ${target} { width: 16px !important; }
      ${target} > svg { display: block !important; }
      ${marker} { display: none; }
    }
    @media (prefers-reduced-motion: reduce) {
      ${marker} [data-rainbow-part="fill"] { transition: none; }
    }
  `;
  document.head.append(style);

  function node(part) {
    const element = document.createElement('span');
    element.setAttribute('data-codex-plus-ext', id);
    element.setAttribute('data-rainbow-part', part);
    return element;
  }

  function refresh() {
    const active = new Set();
    for (const host of document.querySelectorAll(selector)) {
      const match = host.getAttribute('aria-label').match(/(\d+(?:[.,]\d+)?)\s*[%％]/);
      if (!match) continue;
      const percent = Math.max(0, Math.min(100, Number(match[1].replace(',', '.'))));
      active.add(host);
      let meter = meters.get(host);
      if (!meter) {
        const root = node('meter');
        root.setAttribute('aria-hidden', 'true');
        const track = node('track');
        const fill = node('fill');
        const label = node('label');
        track.append(fill);
        root.append(track, label);
        meter = { root, fill, label };
        meters.set(host, meter);
      }
      if (meter.root.parentNode !== host) host.append(meter.root);
      const progress = `${percent}%`;
      if (meter.fill.style.width !== progress) meter.fill.style.width = progress;
      if (meter.label.textContent !== progress) meter.label.textContent = progress;
    }
    for (const [host, meter] of meters) {
      if (!active.has(host)) {
        meter.root.remove();
        meters.delete(host);
      }
    }
  }

  let scheduled = false;
  let disposed = false;
  const observer = new MutationObserver((records) => {
    const relevant = records.some((record) => {
      if (record.type === 'attributes') return record.target.matches(selector) || meters.has(record.target);
      if (meters.has(record.target)) return meters.get(record.target).root.parentNode !== record.target;
      if (record.removedNodes.length && [...meters.keys()].some(host => !host.isConnected)) return true;
      return [...record.addedNodes].some(node => node.nodeType === 1 &&
        (node.matches(hostSelector) || node.querySelector(hostSelector)));
    });
    if (!relevant || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (!disposed) refresh();
    });
  });

  function dispose(event) {
    if (event?.persisted || disposed) return;
    window.removeEventListener('pagehide', dispose);
    disposed = true;
    observer.disconnect();
    for (const meter of meters.values()) meter.root.remove();
    meters.clear();
    style.remove();
  }
  window.addEventListener('pagehide', dispose);
  if (typeof onDispose === 'function') onDispose(dispose);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label'] });
  refresh();
})();
