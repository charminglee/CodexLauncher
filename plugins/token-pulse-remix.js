/*
MIT License

Copyright (c) 2026 LingYingNX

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
  const visibleElement = (node) => !!node && ((node.getClientRects?.().length || 0) > 0 || node.offsetWidth > 0 || node.offsetHeight > 0);
  /**
   * 输入框下方吞吐状态栏。
   *
   * 主指标显示当前会话最近一次有完整计时的输出速度。
   * 本轮平均速度和耗时明细使用 Codex 本地通知：
   * - 首个非空助手或推理增量为首 token 时间；
   * - 首个输出 delta 开始解码，工具开始或消息完成时结束解码区间；
   * - token 用量通知与刚结束的解码区间配对结算，通知延迟不计入时长；
   * - 工具条目开始与完成之间的并集计为工具耗时；
   * - token 用量按线程累计输出增量计入当前轮；
   * - 中途安装时从宿主历史接口回填当前轮并去重。
   *
   * 悬停速度值可查看首 token、工具耗时以及本轮 token 用量。
   */
  window.__codexPlusThroughputStatusLineRuntime?.dispose?.();

  const codexPlusUsageStatusLineId = "codex-plus-throughput-statusline";
  const codexPlusUsagePopoverId = "codex-plus-throughput-popover";
  const codexPlusUsageStyleId = "codex-plus-throughput-statusline-style";
  const codexPlusUsageVersion = 60;
  const codexPlusUsageActiveTickMs = 1000;
  const codexPlusUsageIdleTickMs = 4000;
  const codexPlusUsageStaleTickMs = 15_000;
  const codexPlusUsageLiveContextRefreshMs = 2000;
  const codexPlusUsageMaxTurns = 32;
  const codexPlusUsagePopoverHideMs = 120;
  // 模型真实峰值约 400 tok/s，仪表盘满偏刻度按此对齐。
  const codexPlusUsageSpeedPeak = 400;
  // 整轮平均速度排除过短的样本，减少批量推送造成的偏差。
  const codexPlusUsageSpeedMinimumDecodeMs = 1000;
  const codexPlusUsageSpeedMinimumOutputTokens = 30;
  const codexPlusUsageModelItemTypes = new Set([
    "agentmessage", "plan", "reasoning", "usermessage", "hookprompt", "functioncalloutput",
  ]);
  const codexPlusUsageEvents = [
    "turn/started",
    "turn/completed",
    "hook/started",
    "hook/completed",
    "item/started",
    "item/completed",
    "rawResponseItem/completed",
    "item/agentMessage/delta",
    "item/reasoning/textDelta",
    "item/reasoning/summaryTextDelta",
    "thread/tokenUsage/updated",
  ];

  const codexPlusUsageState = {
    disposed: false,
    timer: 0,
    node: null,
    card: null,
    parts: null,
    popover: null,
    popoverParts: null,
    threadId: "",
    turns: new Map(),
    liveContextByThread: new Map(),
    liveContextFetchedAt: new Map(),
    liveContextPromises: new Map(),
    lastFingerprint: "",
    observer: null,
    hideTimer: 0,
    toolExpanded: false,
    tokenExpanded: false,
    theme: null,
    range: "task",
    customStart: "",
    customEnd: "",
    historyThreadId: "",
    historySamples: [],
    taskUsage: null,
    historyFetchedAt: 0,
    historyLoading: false,
    historyError: "",
    historyPromise: null,
    historyRetryTimer: 0,
    globalUsageLoading: false,
    globalUsageError: "",
    globalUsagePromise: null,
    globalUsageAggregate: null,
    globalUsageKey: "",
    lastSpeeds: new Map(),
    prices: null,
    priceRefreshAt: 0,
    appServicesPromise: null,
    quotaRefreshAt: 0,
    forecast: null,
    nativeLimits: [],
    logLimits: [],
    nativeMessageHandler: null,
    nativeViewHandler: null,
    resizeHandler: null,
    scrollHandler: null,
    pointerMoveHandler: null,
    pointerDownHandler: null,
  };

  const codexPlusUsageSvgNs = "http://www.w3.org/2000/svg";
  const codexPlusUsageHitIconPath = "M487.104 113.792c42.688 0 83.84 6.272 122.688 18.048L580.8 186.432a362.688 362.688 0 1 0 255.936 253.696l54.528-28.8a423.104 423.104 0 1 1-404.16-297.472z m0 241.792h4.032l-34.048 64.256a120.96 120.96 0 1 0 148.096 143.104l63.104-33.408 0.128 7.424a181.312 181.312 0 1 1-181.312-181.312zM721.6 79.872a12.8 12.8 0 0 1 5.504 5.632l68.8 140.416 140.288 68.736a12.8 12.8 0 0 1 0.384 22.784L479.104 560a12.8 12.8 0 0 1-17.28-17.28L704.256 85.248a12.8 12.8 0 0 1 17.28-5.312z m-7.744 116.096l-126.08 237.888 237.888-126.08-56.32-27.584-18.624-9.088-9.088-18.56-27.776-56.576z";
  const codexPlusUsageConsumptionIconPath = "M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5Z";
  const codexPlusUsageMeterGaugePath = "M992.633263 971.829895a40.421053 40.421053 0 1 1-56.589474-57.344 477.776842 477.776842 0 0 0 141.850948-339.536842 485.052632 485.052632 0 0 0-970.105263 0 477.776842 477.776842 0 0 0 141.904842 339.536842 40.421053 40.421053 0 1 1-57.45179 56.966737A560.613053 560.613053 0 0 1 592.842105 13.473684c310.810947 0 563.469474 250.610526 565.894737 561.475369a557.810526 557.810526 0 0 1-166.103579 396.880842zM67.368421 660.210526a40.421053 40.421053 0 1 1 0-80.842105h80.842105a40.421053 40.421053 0 1 1 0 80.842105h-80.842105z m970.105263 0a40.421053 40.421053 0 1 1 0-80.842105h80.842105a40.421053 40.421053 0 1 1 0 80.842105h-80.842105zM200.380632 244.250947a40.582737 40.582737 0 1 1 57.344-57.344l40.421052 40.421053a40.582737 40.582737 0 1 1-57.344 57.344l-40.421052-40.421053z m687.157894 687.157895a40.582737 40.582737 0 0 1 57.344-57.344l40.421053 40.421053a40.582737 40.582737 0 0 1-57.344 57.344l-40.421053-40.421053z m40.421053-744.501895a40.582737 40.582737 0 1 1 57.344 57.344l-40.421053 40.421053a40.582737 40.582737 0 1 1-57.344-57.344l40.421053-40.421053z m-687.157895 687.157895a40.582737 40.582737 0 0 1 57.344 57.344l-40.421052 40.421053a40.582737 40.582737 0 0 1-57.344-57.344l40.421052-40.421053zM552.421053 94.315789a40.421053 40.421053 0 1 1 80.842105 0v80.842106a40.421053 40.421053 0 1 1-80.842105 0v-80.842106z";
  const codexPlusUsageMeterNeedlePath = "m148.749473 436.924632l-40.421052 10.940632c-29.642105 7.006316-58.745263 16.330105-86.878316 27.917473a52.978526 52.978526 0 0 0-15.36 67.476211 35.947789 35.947789 0 0 0 52.11621 16.976842 837.093053 837.093053 0 0 0 88.549053-94.962526l9.701053-10.940632 20.156631-24.252632-27.863579 6.844632z m-61.44-67.47621l40.421053-10.940632c31.959579-8.084211 65.913263-16.168421 99.866947-23.821474l32.714106-7.653052 12.934736-2.856421a40.421053 40.421053 0 0 1 40.421053 64.673684c0 1.994105-4.042105 5.658947-8.08421 10.13221l-21.396211 26.677895c-22.635789 27.486316-45.271579 54.972632-67.098947 80.842105l-9.701053 11.317895a684.732632 684.732632 0 0 1-106.711579 110.69979 116.789895 116.789895 0 0 1-166.965895-47.696843 133.820632 133.820632 0 0 1 43.654737-173.379368 489.903158 489.903158 0 0 1 109.945263-37.995789z";

  function codexPlusUsageText() {
    const language = (document.documentElement?.lang || navigator.language || "").toLowerCase();
    if (language.startsWith("zh")) {
      return {
        speed: (value) => `${value} tok/s`,
        aria: "吞吐状态栏",
        quotaLabels: ["5h", "周"],
        quotaMissing: "未提供",
        quotaMissingTitle: (label) => `Codex 未提供 ${label} 额度数据`,
        quotaRemaining: (label, value) => `${label} 剩余 ${value}`,
        quotaReset: (time) => `${time} 重置`,
        forecast: {
          title: "额度预测", windows: ["5 小时", "7 天"],
          spent: "7D 已用合计", unknown: "未知模型",
          history: "历史记录", used: "已用", tokens: "Tokens", cost: "估价",
          left: "剩余", total: "总计", previous: "上期估算", low: "样本较少",
          missing: "Codex 暂未提供额度数据", waiting: "等待更多用量记录", unmatched: "本地没有匹配的额度记录",
          offline: "暂时无法读取 Codex 本地用量",
        },
        labels: {
          title: "请求速度",
          tool: "工具执行",
          toolKinds: {
            memory: "记忆库",
            skills: "Skills",
            mcp: "MCP",
            hook: "Hook",
            command: "命令执行",
            file: "文件修改",
            imageView: "图像查看",
            imageGeneration: "图像生成",
            webSearch: "网页搜索",
            agent: "智能体",
            dynamic: "工具调用",
            review: "代码审查",
            sleep: "等待",
            contextCompaction: "上下文压缩",
            other: "其他工具",
          },
          toolCalls: (value) => `${value} 次`,
          input: "输入",
          output: "输出",
          cacheRead: "缓存读取",
          hitRate: "缓存命中",
          task: "任务消耗",
          today: "今天消耗",
          yesterday: "昨天消耗",
          week: "近7天消耗",
          localUsage: "Codex 本地会话记录",
          presetTask: "任务",
          presetToday: "今天",
          presetYesterday: "昨天",
          presetWeek: "近7天",
          custom: "区间消耗",
          start: "起始",
          end: "截止",
          toolEmpty: "暂无工具明细",
          loading: "加载中",
          contextWindow: "上下文窗口",
          context: "上下文",
          samples: "模型调用",
          running: "实时统计",
          completed: "本轮已完成",
          waiting: "等待本次模型调用数据",
          turnCalls: "本轮调用",
          turns: "对话轮数",
          totalCalls: "总调用次数",
          averageSpeed: "本轮平均",
        },
        seconds: "秒",
        minutes: "分",
        unavailable: "--",
      };
    }
    return {
      speed: (value) => `${value} tok/s`,
      aria: "Throughput status line",
      quotaLabels: ["5h", "7D"],
      quotaMissing: "N/A",
      quotaMissingTitle: (label) => `Codex did not report the ${label.toLowerCase()} limit`,
      quotaRemaining: (label, value) => `${label} remaining ${value}`,
      quotaReset: (time) => `Resets ${time}`,
      forecast: {
        title: "Quota forecast", windows: ["5 hours", "7 days"],
        spent: "Usage", unknown: "Unknown model",
        history: "History", used: "Used", tokens: "Tokens", cost: "Cost",
        left: "Left", total: "Total", previous: "Prior", low: "Early",
        missing: "No quota reported by Codex", waiting: "Waiting for more usage", unmatched: "No matching local quota records",
        offline: "Local Codex usage unavailable",
      },
      labels: {
        title: "Last request speed",
        tool: "Tools",
        toolKinds: {
          memory: "Memory",
          skills: "Skills",
          mcp: "MCP",
          hook: "Hook",
          command: "Commands",
          file: "File changes",
          imageView: "Image view",
          imageGeneration: "Image generation",
          webSearch: "Web search",
          agent: "Agents",
          dynamic: "Tool calls",
          review: "Review",
          sleep: "Sleep",
          contextCompaction: "Context compaction",
          other: "Other tools",
        },
        toolCalls: (value) => `${value} call${value === 1 ? "" : "s"}`,
        input: "Input",
        output: "Output",
        cacheRead: "Cache read",
        hitRate: "Cache hit",
        task: "Task usage",
        today: "Today",
        yesterday: "Yesterday",
        week: "Last 7 days",
        localUsage: "Local Codex sessions",
        presetTask: "Task",
        presetToday: "Today",
        presetYesterday: "Yesterday",
        presetWeek: "7 days",
        custom: "Range",
        start: "Start",
        end: "End",
        toolEmpty: "No tool details",
        loading: "Loading",
        contextWindow: "Context window",
        context: "Context",
        samples: "Model calls",
        running: "Live",
        completed: "Turn completed",
        waiting: "Waiting for model-call data",
        turnCalls: "Calls this turn",
        turns: "Turns",
        totalCalls: "Total calls",
        averageSpeed: "Turn average",
      },
      seconds: "s",
      minutes: "min",
      unavailable: "--",
    };
  }

  function codexPlusUsageSyncTheme(card) {
    const theme = card.closest("[data-theme]")?.dataset.theme;
    const host = theme === "light" || theme === "dark"
      ? theme
      : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    if (host === codexPlusUsageState.theme) return;
    codexPlusUsageState.theme = host;
    if (codexPlusUsageState.popover) codexPlusUsageState.popover.dataset.theme = host;
  }

  function codexPlusUsageInstallStyle() {
    const existing = document.getElementById(codexPlusUsageStyleId);
    existing?.remove();
    const style = document.createElement("style");
    style.id = codexPlusUsageStyleId;
    style.dataset.version = String(codexPlusUsageVersion);
    style.dataset.codexPlusExt = "user-throughput-statusline";
    style.textContent = `
      #${codexPlusUsageStatusLineId}{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;box-sizing:border-box;width:100%;margin:6px 0 0;padding:0 10px;font:inherit;font-size:12px;line-height:17px;color:var(--color-token-text-secondary,rgba(205,205,215,.95));color:color-mix(in srgb,var(--color-token-text-primary,#dfdfdf) 82%,transparent);user-select:none}
      #${codexPlusUsageStatusLineId}[data-hidden="true"]{display:none}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-speed{display:inline-flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:3px 5px;box-sizing:border-box;min-width:0;max-width:100%;padding:1px 7px;border:0;border-radius:6px;background:transparent;color:inherit;font:inherit;font-variant-numeric:tabular-nums;cursor:pointer;outline:none}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-speed:hover{background:color-mix(in srgb,currentColor 8%,transparent)}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-speed:focus-visible{box-shadow:0 0 0 2px color-mix(in srgb,currentColor 30%,transparent)}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-value,
      #${codexPlusUsageStatusLineId} .codex-plus-usage-hit,
      #${codexPlusUsageStatusLineId} .codex-plus-usage-consumption{font-size:12px;line-height:17px;font-weight:430}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-rate{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-speed svg{flex:0 0 auto;width:14px;height:13px;opacity:.8}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-speed [data-role="needle"]{transform-box:view-box;transform-origin:592.842105px 575.157895px;transition:transform .3s cubic-bezier(.22,1,.36,1);will-change:transform}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-hit,
      #${codexPlusUsageStatusLineId} .codex-plus-usage-consumption{display:inline-flex;align-items:center;gap:3px;opacity:1;white-space:nowrap}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-hit::before,
      #${codexPlusUsageStatusLineId} .codex-plus-usage-consumption::before{content:"·";margin-right:5px;opacity:.55}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-quota{display:inline-flex;align-items:center;gap:8px;white-space:nowrap}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-quota::before{content:"";height:12px;margin-inline-start:-7px;border-inline-start:1px solid color-mix(in srgb,currentColor 23%,transparent)}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-quota b{font-weight:550}
      #${codexPlusUsageStatusLineId} .codex-plus-usage-quota [data-quota-label]{opacity:.78}
      #codex-plus-throughput-popover{position:fixed;z-index:2147483400;box-sizing:border-box;width:min(300px,calc(100vw - 24px));max-height:min(76vh,560px);overflow:auto;padding:12px 14px;border:1px solid #28243a;border-radius:10px;background:#181524;color:#e2e8f0;box-shadow:0 14px 38px rgba(0,0,0,.32);font:12px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;pointer-events:auto;scrollbar-width:thin;color-scheme:dark;transition:background-color .15s ease,border-color .15s ease,color .15s ease}
      #codex-plus-throughput-popover[hidden]{display:none}
      #codex-plus-throughput-popover[data-view="quota"]>:not(.codex-plus-forecast),
      #codex-plus-throughput-popover:not([data-view="quota"])>.codex-plus-forecast{display:none}
      #codex-plus-throughput-popover[data-theme="light"]{border-color:#d5dbe6;background:#f7f8fb;color:#1f2937;box-shadow:0 14px 38px rgba(15,23,42,.16);color-scheme:light}
      .codex-plus-panel{--healthy:#45dab3;--warn:#fbbf24;--low:#fb818c;--muted:#b8b4ca}
      [data-theme="light"]>.codex-plus-panel{--healthy:#04785e;--warn:#a35b00;--low:#c42b3b;--muted:#596579}
      .codex-plus-panel header{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:2px 6px;font-size:13px;font-weight:650}
      .codex-plus-panel small{color:var(--muted);font-size:11px;font-weight:450}
      .codex-plus-panel section{--accent:var(--healthy);padding-top:10px}
      .codex-plus-panel section+section,.codex-plus-forecast .quota-spent{margin-top:10px;border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)}
      .codex-plus-forecast .quota-spent{padding-top:8px}
      .codex-plus-forecast .quota-spent .quota-line span:first-child{overflow-wrap:anywhere}
      .codex-plus-panel section[data-level="warn"]{--accent:var(--warn)}
      .codex-plus-panel section[data-level="low"]{--accent:var(--low)}
      .codex-plus-panel strong{color:var(--accent);font-size:14px}
      .codex-plus-panel header small{margin-left:auto}
      .codex-plus-panel .usage-track{overflow:hidden;height:4px;border-radius:2px;background:color-mix(in srgb,currentColor 13%,transparent);margin:5px 0 6px}
      .codex-plus-panel .usage-track span{display:block;height:100%;background:var(--accent);border-radius:inherit}
      .codex-plus-forecast .quota-line{display:grid;grid-template-columns:1fr auto auto;align-items:baseline;gap:3px 10px;font-size:13px;font-weight:600}
      .codex-plus-forecast .quota-line+.quota-line{font-size:12px;font-weight:450;color:var(--muted)}
      .codex-plus-forecast .quota-line span:last-child{min-width:68px;text-align:right}
      .codex-plus-forecast .quota-line small{display:inline-block;margin-left:6px;white-space:nowrap}
      .codex-plus-forecast .quota-history{width:100%;border-collapse:collapse;font:inherit;color:inherit}
      .codex-plus-forecast .quota-history :is(th,td){padding:0 0 0 8px;text-align:right;white-space:nowrap;color:var(--muted);font-weight:450}
      .codex-plus-forecast .quota-history :is(th,td):first-child{padding:0;text-align:left;white-space:normal}
      .codex-plus-forecast .quota-history :is(th,td):last-child{width:68px;padding-left:10px;box-sizing:content-box}
      .codex-plus-forecast .quota-history th{font-size:11px}
      .codex-plus-forecast .quota-history th:first-child{color:inherit;font-size:13px;font-weight:600}
      .codex-plus-speed>section:first-child{padding-top:0}
      .codex-plus-speed [data-role="context-section"]+section{margin-top:0;border:0;padding-top:0}
      .codex-plus-speed .speed-line{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12px;font-weight:450;color:var(--muted)}
      .codex-plus-speed .speed-line:first-child{font-size:13px;font-weight:600;color:inherit}
      .codex-plus-speed button{border:0;background:transparent;padding:0;font:inherit;color:inherit;cursor:pointer}
      .codex-plus-speed button:focus-visible,.codex-plus-speed input:focus-visible{outline:2px solid var(--healthy);outline-offset:2px}
      .codex-plus-speed button.speed-line{width:100%;line-height:inherit;border-radius:4px;text-align:left}
      .codex-plus-speed button.speed-line:enabled:hover,.codex-plus-throughput-preset:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
      .codex-plus-speed button.speed-line:disabled{cursor:default}
      .codex-plus-speed button.speed-line:enabled span:first-child::after{content:"";display:inline-block;width:5px;height:5px;margin:0 0 3px 7px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
      .codex-plus-speed button.speed-line[aria-expanded="true"] span:first-child::after{transform:translateY(2px) rotate(225deg)}
      .codex-plus-throughput-popover-panel{margin:6px 0;padding:7px;border-radius:6px;background:color-mix(in srgb,currentColor 5%,transparent);font-size:11px}
      .codex-plus-throughput-tool-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;color:var(--muted)}
      .codex-plus-throughput-tool-row span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .codex-plus-throughput-presets{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px}
      .codex-plus-speed .codex-plus-throughput-preset{padding:3px 0;border-radius:4px;font-size:10px}
      .codex-plus-speed .codex-plus-throughput-preset[aria-pressed="true"]{background:color-mix(in srgb,var(--healthy) 14%,transparent);color:var(--healthy);font-weight:650}
      .codex-plus-throughput-time{display:flex;align-items:center;justify-content:space-between;gap:4px;margin-top:5px;color:var(--muted)}
      .codex-plus-throughput-time input{box-sizing:border-box;width:166px;min-width:0;padding:2px 4px;border:1px solid color-mix(in srgb,currentColor 15%,transparent);border-radius:4px;background:transparent;font:inherit;color:inherit}
    `;
    document.head?.appendChild(style);
  }

  function codexPlusUsageFilledIcon(pathData, viewBox, width, height) {
    const svg = document.createElementNS(codexPlusUsageSvgNs, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(codexPlusUsageSvgNs, "path");
    path.setAttribute("d", pathData);
    svg.appendChild(path);
    return svg;
  }

  function codexPlusUsageStrokeIcon(pathData, viewBox, width, height, strokeWidth = 1.9) {
    const svg = document.createElementNS(codexPlusUsageSvgNs, "svg");
    svg.setAttribute("viewBox", viewBox);
    svg.setAttribute("width", String(width));
    svg.setAttribute("height", String(height));
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", String(strokeWidth));
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(codexPlusUsageSvgNs, "path");
    path.setAttribute("d", pathData);
    svg.appendChild(path);
    return svg;
  }

  function codexPlusUsageMeterIcon() {
    const svg = document.createElementNS(codexPlusUsageSvgNs, "svg");
    svg.setAttribute("viewBox", "0 0 1185 1024");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "13");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    const gauge = document.createElementNS(codexPlusUsageSvgNs, "path");
    gauge.setAttribute("d", codexPlusUsageMeterGaugePath);
    const needle = document.createElementNS(codexPlusUsageSvgNs, "g");
    needle.dataset.role = "needle";
    const pointer = document.createElementNS(codexPlusUsageSvgNs, "path");
    pointer.setAttribute("d", codexPlusUsageMeterNeedlePath);
    pointer.setAttribute("transform", "translate(552.421053 94.315789)");
    needle.appendChild(pointer);
    svg.append(gauge, needle);
    return { svg, needle };
  }

  function codexPlusUsageNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : null;
  }

  function codexPlusUsageFieldNumber(source, keys) {
    if (!source || typeof source !== "object") return null;
    for (const key of keys) {
      const value = codexPlusUsageNumber(source[key]);
      if (value != null) return value;
    }
    return null;
  }

  function codexPlusUsageTokenTotals(source) {
    if (!source || typeof source !== "object") return null;
    const input = codexPlusUsageFieldNumber(source, ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"]);
    const explicitInput = codexPlusUsageFieldNumber(source, ["inputTotalTokens", "input_total_tokens", "promptTotalTokens", "prompt_total_tokens"]);
    const cached = codexPlusUsageFieldNumber(source, [
      "cachedInputTokens", "cached_input_tokens", "cacheReadInputTokens", "cache_read_input_tokens", "cachedTokens", "cached_tokens",
    ]) ?? codexPlusUsageFieldNumber(source.inputTokensDetails, ["cachedTokens", "cached_tokens"])
      ?? codexPlusUsageFieldNumber(source.input_tokens_details, ["cachedTokens", "cached_tokens"])
      ?? codexPlusUsageFieldNumber(source.promptTokensDetails, ["cachedTokens", "cached_tokens"])
      ?? codexPlusUsageFieldNumber(source.prompt_tokens_details, ["cachedTokens", "cached_tokens"]);
    const cacheWrite = codexPlusUsageFieldNumber(source, [
      "cacheWriteInputTokens", "cache_write_input_tokens", "cacheCreationInputTokens", "cache_creation_input_tokens",
    ]);
    const output = codexPlusUsageFieldNumber(source, ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"]);
    const explicitTotal = codexPlusUsageFieldNumber(source, ["totalTokens", "total_tokens"]);
    if ([input, explicitInput, cached, cacheWrite, output, explicitTotal].every((value) => value == null)) return null;
    const inputFromTotal = explicitTotal != null && output != null ? Math.max(0, explicitTotal - output) : null;
    const inputTotal = Math.max(0, ...[input, explicitInput, cached, cacheWrite, inputFromTotal].filter((value) => value != null));
    const total = Math.max(explicitTotal ?? 0, (input ?? 0) + (output ?? 0), (cached ?? 0) + (cacheWrite ?? 0) + (output ?? 0));
    return { input: inputTotal, cached: cached ?? 0, output: output ?? 0, total };
  }

  function codexPlusUsageClamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  function codexPlusUsageNormalizeThreadId(value) {
    const id = String(value || "").replace(/^local:/, "").trim();
    if (!id || id === "__proto__" || id === "prototype" || id === "constructor") return "";
    return /^[A-Za-z0-9_.-]{8,128}$/.test(id) ? id : "";
  }

  function codexPlusUsageUuidV7Timestamp(value) {
    const compact = String(value || "").replace(/-/g, "");
    if (!/^[0-9a-f]{12}/i.test(compact)) return null;
    const timestamp = Number.parseInt(compact.slice(0, 12), 16);
    return Number.isSafeInteger(timestamp) && timestamp >= 1_000_000_000_000
      ? timestamp
      : null;
  }

  function codexPlusUsageEventData(payload) {
    return payload?.method ? (payload.params || {}) : (payload || {});
  }

  function codexPlusUsageEventThreadId(data) {
    return codexPlusUsageNormalizeThreadId(data?.threadId || data?.thread_id);
  }

  function codexPlusUsageEventIsLocal(data) {
    return ![data?.hostId, data?.host_id].some((host) => typeof host === "string" && host !== "local");
  }

  function codexPlusUsageEventTurnId(data) {
    return String(data?.turnId || data?.turn_id || data?.turn?.id || "").trim();
  }

  function codexPlusUsageAcceptsTurnEvent(previous, method, turnId) {
    return method === "turn/started"
      || !previous?.turnId
      || !turnId
      || previous.turnId === turnId;
  }

  function codexPlusUsageItemType(value) {
    return String(value || "").replace(/[_\s-]/g, "").toLowerCase();
  }

  function codexPlusUsageIsToolItem(type) {
    const normalized = codexPlusUsageItemType(type);
    return normalized.length > 0 && !codexPlusUsageModelItemTypes.has(normalized);
  }

  function codexPlusUsageFirstString(source, keys) {
    const value = keys
      .map((key) => source?.[key])
      .find((candidate) => typeof candidate === "string" && candidate.trim());
    return String(value || "").trim();
  }

  function codexPlusUsageBaseName(value) {
    const text = String(value || "").trim().replace(/[?#].*$/, "");
    return text.split(/[\\/]/).filter(Boolean).pop() || text;
  }

  function codexPlusUsageSkillNamesFromText(value) {
    const names = new Set();
    for (const match of String(value || "").matchAll(/(?:^|[\\/])([^\\/\r\n"'`]+)[\\/]SKILL\.md(?=$|[\s"'`])/gi)) {
      const name = String(match[1] || "").trim();
      if (name) names.add(name);
    }
    return [...names];
  }

  function codexPlusUsageCommandText(item) {
    const actions = Array.isArray(item?.commandActions)
      ? item.commandActions
      : Array.isArray(item?.command_actions) ? item.command_actions : [];
    const parsed = Array.isArray(item?.parsed_cmd) ? item.parsed_cmd : [];
    return [
      Array.isArray(item?.command) ? item.command.join(" ") : item?.command,
      ...actions.map((entry) => codexPlusUsageFirstString(entry, ["command", "cmd"])),
      ...parsed.map((entry) => codexPlusUsageFirstString(entry, ["path", "cmd", "name"])),
    ].filter((value) => typeof value === "string" && value.trim()).join("\n");
  }

  function codexPlusUsageSkillNamesFromCommand(item) {
    return codexPlusUsageSkillNamesFromText(codexPlusUsageCommandText(item));
  }

  function codexPlusUsageSkillNames(item) {
    const names = new Set();
    for (const entry of item?.content || []) {
      if (entry?.type === "skill") {
        const name = String(entry.name || codexPlusUsageBaseName(entry.path) || "").trim();
        if (name) names.add(name);
      }
      if (entry?.type !== "text" || typeof entry.text !== "string") continue;
      for (const name of codexPlusUsageSkillNamesFromText(entry.text)) names.add(name);
    }
    return [...names];
  }

  function codexPlusUsageSkillKind(skill) {
    return {
      key: "skills",
      fallback: "Skills",
      label: `${codexPlusUsageToolLabel("skills", "Skills")} · ${skill}`,
    };
  }

  function codexPlusUsageToolKind(item) {
    const typeRaw = String(item?.type || "").trim();
    const type = codexPlusUsageItemType(typeRaw);
    const server = codexPlusUsageFirstString(item, ["server", "serverName", "server_name", "mcpServer", "mcp_server"]);
    const tool = codexPlusUsageFirstString(item, ["toolName", "tool_name", "tool", "name"]);
    const namespace = codexPlusUsageFirstString(item, ["namespace"]);
    const plugin = codexPlusUsageFirstString(item, ["pluginId", "plugin_id"]);
    const script = codexPlusUsageFirstString(item, ["scriptPath", "script_path"]);
    const label = codexPlusUsageFirstString(item, ["label", "title"]);
    const command = codexPlusUsageCommandText(item);
    const identity = [typeRaw, server, tool, namespace, plugin, script, label].join(" ").toLowerCase();
    const fallback = (tool || label || namespace || server || typeRaw || "tool").slice(0, 80);
    const result = (key, name = "") => {
      const parts = [codexPlusUsageToolLabel(key, fallback), String(name || "").trim()].filter(Boolean);
      return { key, fallback, label: parts.join(" · ").slice(0, 120) };
    };

    if (/hindsight|memory|memories|knowledge.?base/.test(identity)
        || /(?:^|[\\/])\.codex[\\/]+memories(?:[\\/]|$)/i.test(command)) {
      return result("memory", server || tool);
    }
    if (/skill\.md|(?:^|[\\/])\.(?:agents|codex)[\\/]+skills(?:[\\/]|$)/i.test(command)
        || /(?:^|[\s:/\\])skills?(?:$|[-_\s:/\\])/.test(identity)) {
      return result("skills", tool || label);
    }
    if (type.startsWith("hook") || /\bhooks?\b/.test(identity)) return result("hook", label || tool);
    if (type === "mcptoolcall" || server) return result("mcp", server || tool);
    if (type === "commandexecution"
        || type === "filechange"
        || type.includes("applypatch")
        || type.includes("filechange")
        || type === "imageview"
        || type === "collabagenttoolcall"
        || type === "subagentactivity"
        || type === "dynamictoolcall"
        || type === "functioncalloutput") {
      return result("other");
    }
    if (type === "imagegeneration") return result("imageGeneration");
    if (type === "websearch") return result("webSearch");
    if (type === "enteredreviewmode" || type === "exitedreviewmode") return result("review");
    if (type === "sleep") return result("sleep");
    if (type === "contextcompaction") return result("contextCompaction");

    const key = `tool:${(fallback || "other").toLowerCase()}`.slice(0, 100);
    return { key, fallback, label: fallback || codexPlusUsageToolLabel("other", "tool") };
  }

  function codexPlusUsageAttributedToolKind(turn, item) {
    const hintedSkills = codexPlusUsageSkillNamesFromCommand(item);
    if (hintedSkills.length) turn.activeSkills = hintedSkills;
    const base = codexPlusUsageToolKind(item);
    if (["hook", "mcp", "memory"].includes(base.key)) return base;
    const skill = String(turn?.activeSkills?.at(-1) || "").trim();
    return skill ? codexPlusUsageSkillKind(skill) : base;
  }

  function codexPlusUsageToolLabel(categoryKey, fallback) {
    const labels = codexPlusUsageText().labels.toolKinds;
    return labels[categoryKey] || fallback || labels.other;
  }

  function codexPlusUsageMergedDuration(intervals) {
    if (!Array.isArray(intervals) || !intervals.length) return 0;
    const ordered = intervals
      .filter((interval) => Array.isArray(interval) && Number.isFinite(interval[0]) && Number.isFinite(interval[1]))
      .map((interval) => [Math.min(interval[0], interval[1]), Math.max(interval[0], interval[1])])
      .sort((left, right) => left[0] - right[0]);
    if (!ordered.length) return 0;
    let total = 0;
    let [start, end] = ordered[0];
    for (let index = 1; index < ordered.length; index += 1) {
      const [nextStart, nextEnd] = ordered[index];
      if (nextStart <= end) {
        end = Math.max(end, nextEnd);
      } else {
        total += end - start;
        start = nextStart;
        end = nextEnd;
      }
    }
    return total + end - start;
  }

  function codexPlusUsageSameTotals(left, right) {
    if (!left || !right) return false;
    return ["input", "cached", "output", "total"].every((key) => left[key] === right[key]);
  }

  function codexPlusUsageCreateTurn(threadId, turnId, startedAt, totalOutputSeen = null, totalUsageSeen = null) {
    return {
      threadId,
      turnId: turnId || "",
      startedAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
      completedAt: null,
      status: "running",
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      totalTokens: 0,
      usageSamples: 0,
      totalOutputSeen: Number.isFinite(totalOutputSeen) ? totalOutputSeen : null,
      totalInputSeen: Number.isFinite(totalUsageSeen?.input) ? totalUsageSeen.input : null,
      totalCachedInputSeen: Number.isFinite(totalUsageSeen?.cached) ? totalUsageSeen.cached : null,
      totalTokenSeen: Number.isFinite(totalUsageSeen?.total) ? totalUsageSeen.total : null,
      contextTokens: null,
      contextWindow: null,
      firstTokenAt: null,
      decodeStartedAt: null,
      decodeMs: 0,
      pendingDecodeMs: 0,
      pendingCall: null,
      measuredCalls: new Set(),
      measuredOutput: 0,
      measuredDecodeMs: 0,
      activeSkills: [],
      historySeeded: false,
      observedFromStart: false,
      lastHistorySample: null,
      skipMatchingUsage: false,
      appliedTotals: new Set(),
      toolIntervals: [],
      toolDetails: [],
      activeTools: new Map(),
      lastEventAt: Number.isFinite(startedAt) ? startedAt : Date.now(),
    };
  }

  function codexPlusUsageFlushDecode(turn, at) {
    if (!turn || turn.decodeStartedAt == null) return;
    const duration = Math.max(0, at - turn.decodeStartedAt);
    turn.decodeMs += duration;
    turn.pendingDecodeMs += duration;
    turn.decodeStartedAt = null;
    codexPlusUsageSettleCall(turn);
  }

  // 用量和解码结束通知可能先后到达，缺失的计数或时长不能带入下一次请求。
  function codexPlusUsageSettleCall(turn) {
    if (!turn.pendingCall || turn.decodeStartedAt != null) return;
    const { output, cumulative } = turn.pendingCall;
    const decodeMs = turn.pendingDecodeMs;
    turn.pendingCall = null;
    turn.pendingDecodeMs = 0;
    codexPlusUsageRememberSpeed(turn.threadId, output, decodeMs, Date.now());
    codexPlusUsageRecordTurnSpeed(turn, output, decodeMs, cumulative);
  }

  function codexPlusUsageCloseActiveTools(turn, at) {
    if (!turn?.activeTools?.size) return;
    for (const [id, tool] of turn.activeTools) {
      codexPlusUsageRecordTool(turn, id, tool, tool?.startedAt, at);
    }
    turn.activeTools.clear();
  }

  function codexPlusUsageRecordTool(turn, id, kind, startedAt, endedAt, durationMs = null) {
    if (!turn || !kind) return;
    const duration = codexPlusUsageNumber(durationMs);
    // Number(null) === 0，必须显式排除空值，否则会把 1970 当成工具起点。
    let start = startedAt == null ? null : codexPlusUsageNumber(startedAt);
    const end = endedAt == null ? null : codexPlusUsageNumber(endedAt);
    // 宿主给出的实测时长最可信：即使有 startedAt 也用它对齐，避免事件间隔充当耗时。
    if (duration > 0 && end != null) start = end - duration;
    // 起点未知则只记可见明细，不把未知跨度算成工具耗时，否则会跨过整段思考时间。
    const valid = start != null && end > start;
    if (valid) turn.toolIntervals.push([start, end]);
    if (kind.visible !== false) {
      turn.toolDetails.push({
        id: String(id || `${kind.key}:${turn.toolDetails.length}`),
        categoryKey: kind.key,
        fallback: kind.fallback,
        label: kind.label,
        startedAt: valid ? start : null,
        endedAt: valid ? end : null,
      });
    }
  }

  function codexPlusUsageApplyEvent(turn, method, payload, now) {
    if (!turn) return turn;
    const at = Number.isFinite(now) ? now : Date.now();
    const data = codexPlusUsageEventData(payload);
    const touchEvent = (timestamp = at) => {
      if (turn.completedAt == null && Number.isFinite(timestamp)) {
        turn.lastEventAt = Math.max(turn.lastEventAt ?? 0, timestamp);
      }
    };

    if (method === "item/agentMessage/delta"
        || method === "item/reasoning/textDelta"
        || method === "item/reasoning/summaryTextDelta") {
      if (typeof data.delta === "string" && data.delta.length > 0) {
        touchEvent();
        if (turn.firstTokenAt == null) turn.firstTokenAt = at;
        if (turn.decodeStartedAt == null) turn.decodeStartedAt = at;
      }
      return turn;
    }

    if (method === "hook/started" || method === "hook/completed") {
      touchEvent();
      const run = data.run || {};
      const id = `hook:${run.id || `${run.eventName || "hook"}:${run.startedAt || at}`}`;
      const hookName = codexPlusUsageFirstString(run, ["eventName", "event_name"]);
      const hookHandler = codexPlusUsageFirstString(run, ["handlerType", "handler_type"]);
      const kind = {
        key: "hook",
        fallback: "Hook",
        label: [codexPlusUsageToolLabel("hook", "Hook"), hookName, hookHandler].filter(Boolean).join(" · "),
      };
      if (method === "hook/started") {
        if (!turn.activeTools.has(id)) turn.activeTools.set(id, { ...kind, startedAt: at });
      } else {
        const active = turn.activeTools.get(id);
        const startedAt = active?.startedAt ?? codexPlusUsageNumber(run.startedAt);
        const completedAt = codexPlusUsageNumber(run.completedAt) ?? at;
        codexPlusUsageRecordTool(turn, id, kind, startedAt, completedAt, run.durationMs ?? run.duration_ms);
        turn.activeTools.delete(id);
      }
      return turn;
    }

    if (method === "rawResponseItem/completed") {
      const item = data.item;
      if (codexPlusUsageItemType(item?.type) === "customtoolcall") {
        touchEvent();
        const id = item.call_id || item.callId || item.id || `custom:${turn.toolDetails.length}`;
        codexPlusUsageRecordTool(turn, id, codexPlusUsageAttributedToolKind(turn, { ...item, type: item.name || item.type }));
      }
      return turn;
    }

    if (method === "item/started") {
      touchEvent();
      const item = data.item;
      if (item?.id && codexPlusUsageIsToolItem(item.type)) {
        codexPlusUsageFlushDecode(turn, at);
        if (!turn.activeTools.has(item.id)) {
          const kind = codexPlusUsageAttributedToolKind(turn, item);
          turn.activeTools.set(item.id, { ...kind, startedAt: at });
        }
      }
      return turn;
    }

    if (method === "item/completed") {
      touchEvent();
      const item = data.item;
      if (item?.id && codexPlusUsageIsToolItem(item.type)) {
        const active = turn.activeTools.get(item.id);
        const kind = codexPlusUsageAttributedToolKind(turn, item);
        codexPlusUsageRecordTool(
          turn,
          item.id,
          kind,
          active?.startedAt,
          at,
          item.durationMs ?? item.duration_ms,
        );
        turn.activeTools.delete(item.id);
      }
      if (codexPlusUsageItemType(item?.type) === "usermessage") {
        turn.activeSkills = codexPlusUsageSkillNames(item);
      }
      if (codexPlusUsageItemType(item?.type) === "hookprompt") {
        for (const [index, fragment] of (item.fragments || []).entries()) {
          const id = `hook:${fragment.hookRunId || fragment.hook_run_id || `${item.id}:${index}`}`;
          codexPlusUsageRecordTool(turn, id, {
            key: "hook",
            fallback: "Hook",
            label: codexPlusUsageToolLabel("hook", "Hook"),
          });
        }
      }
      if (["agentmessage", "plan"].includes(codexPlusUsageItemType(item?.type))) codexPlusUsageFlushDecode(turn, at);
      return turn;
    }

    if (method === "thread/tokenUsage/updated") {
      const usage = data.tokenUsage || data.token_usage || {};
      const total = usage.total || usage;
      const last = usage.last || total;
      const current = codexPlusUsageTokenTotals(total);
      if (!current) return turn;
      const previous = codexPlusUsageTokenTotals(last)
        ?? { input: 0, cached: 0, output: 0, total: 0 };
      const contextWindow = codexPlusUsageNumber(usage.modelContextWindow ?? usage.model_context_window);
      if (contextWindow && contextWindow > 0) turn.contextWindow = contextWindow;
      const contextTokens = previous.total ?? current.total;
      if (contextTokens != null) turn.contextTokens = contextTokens;
      // 同一累计值已经计入过就整条丢弃，重放的旧通知不再重复累加。
      if (current.total != null && turn.appliedTotals?.has(current.total)) {
        return turn;
      }
      const samples = [
        ["inputTokens", "totalInputSeen", current.input, previous.input],
        ["cachedInputTokens", "totalCachedInputSeen", current.cached, previous.cached],
        ["outputTokens", "totalOutputSeen", current.output, previous.output],
        ["totalTokens", "totalTokenSeen", current.total, previous.total],
      ];
      const duplicateHistory = turn.skipMatchingUsage
        && codexPlusUsageSameTotals(previous, turn.lastHistorySample);
      if (duplicateHistory) {
        for (const [, seenField, currentValue] of samples) {
          turn[seenField] = currentValue;
        }
        if (current.total != null) turn.appliedTotals?.add(current.total);
        turn.skipMatchingUsage = false;
        turn.lastHistorySample = null;
        return turn;
      }
      let changed = false;
      const previousOutput = turn.totalOutputSeen;
      let outputDelta = 0;
      for (const [field, seenField, current, lastValue] of samples) {
        if (current == null) continue;
        if (turn[seenField] == null || current < turn[seenField]) {
          turn[seenField] = Math.max(0, current - lastValue);
        }
        const delta = Math.max(0, current - turn[seenField]);
        if (delta > 0) {
          turn[field] += delta;
          if (field === "outputTokens") outputDelta = delta;
          changed = true;
        }
        turn[seenField] = current;
      }
      if (current.total != null && turn.appliedTotals) {
        turn.appliedTotals.add(current.total);
        if (turn.appliedTotals.size > 256) turn.appliedTotals.delete(turn.appliedTotals.values().next().value);
      }
      if (changed) {
        touchEvent();
        turn.usageSamples += 1;
        // 只有累计用量时，首条通知只能建立基准。
        const hasBaseline = previousOutput != null && current.output >= previousOutput;
        turn.pendingCall = {
          output: usage.last ? previous.output : (hasBaseline ? outputDelta : 0),
          cumulative: current.total,
        };
        codexPlusUsageSettleCall(turn);
      }
      turn.skipMatchingUsage = false;
      turn.lastHistorySample = null;
      return turn;
    }

    if (method === "turn/completed") {
      const completedAt = codexPlusUsageNumber(data.turn?.completedAt);
      const durationMs = codexPlusUsageNumber(data.turn?.durationMs);
      const end = completedAt != null ? completedAt * 1000 : (durationMs != null ? turn.startedAt + durationMs : at);
      codexPlusUsageFlushDecode(turn, end);
      codexPlusUsageCloseActiveTools(turn, end);
      turn.completedAt = Math.max(turn.startedAt, end);
      turn.lastEventAt = turn.completedAt;
      turn.status = String(data.turn?.status || "completed");
      return turn;
    }

    return turn;
  }

  function codexPlusUsageDecodeSpeed(outputTokens, decodeMs) {
    return outputTokens > 0 && decodeMs > 0 ? outputTokens / (decodeMs / 1000) : null;
  }

  function codexPlusUsageMeasuredSpeed(output, decodeMs) {
    if (!(output >= codexPlusUsageSpeedMinimumOutputTokens && decodeMs >= codexPlusUsageSpeedMinimumDecodeMs)) return null;
    const speed = codexPlusUsageDecodeSpeed(output, decodeMs);
    return speed <= codexPlusUsageSpeedPeak ? speed : null;
  }

  function codexPlusUsageRecordTurnSpeed(turn, output, decodeMs, key) {
    // 实时通知和历史记录用相同的累计 Token 数标识一次请求。
    if (turn.measuredCalls.has(key) || codexPlusUsageMeasuredSpeed(output, decodeMs) == null) return;
    turn.measuredCalls.add(key);
    turn.measuredOutput += output;
    turn.measuredDecodeMs += decodeMs;
  }

  // 未收到 turn/completed 时（例如切换会话漏收结束通知），在无活跃事件或解码超时后冻结在最后事件时刻，避免速度随时间持续衰减。
  function codexPlusUsageTurnEffectiveEnd(turn, now) {
    if (!turn) return Number.isFinite(now) ? now : Date.now();
    if (turn.completedAt != null) return turn.completedAt;
    const at = Number.isFinite(now) ? now : Date.now();
    const hasActiveTools = (turn.activeTools?.size || 0) > 0;
    const lastEventAt = Number.isFinite(turn.lastEventAt) && turn.lastEventAt >= 0 ? turn.lastEventAt : null;
    const staleDecode = turn.decodeStartedAt != null && lastEventAt != null && at - lastEventAt > 5000;
    const idleNoEvent = !hasActiveTools
      && lastEventAt != null
      && (turn.decodeStartedAt == null || staleDecode);
    return idleNoEvent ? Math.max(turn.startedAt, Math.min(at, lastEventAt)) : at;
  }

  function codexPlusUsageNeedsHistoryRefresh(turn) {
    if (!turn) return false;
    if (!(turn.usageSamples > 0) || !(turn.outputTokens > 0)) return true;
    if (turn.historySeeded) return false;
    return !turn.observedFromStart;
  }

  function codexPlusUsageFormatSpeed(value) {
    const clamped = Math.max(0, Number(value) || 0);
    return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10);
  }

  function codexPlusUsageContextSnapshot(turn, liveContext) {
    const currentWindow = codexPlusUsageNumber(
      liveContext?.contextWindow
      ?? liveContext?.modelContextWindow
      ?? liveContext?.context_window,
    );
    const currentTokens = codexPlusUsageNumber(
      liveContext?.contextTokens
      ?? liveContext?.contextUsed
      ?? liveContext?.context_used
      ?? liveContext?.totalTokens,
    );
    const window = currentWindow > 0 ? currentWindow : turn?.contextWindow;
    const tokens = currentTokens ?? codexPlusUsageNumber(turn?.contextTokens);
    const percent = window > 0 && tokens != null
      ? codexPlusUsageClamp(tokens / window * 100, 0, 100)
      : null;
    return { percent, window, tokens };
  }

  function codexPlusUsageLatestLiveContext(events) {
    if (!Array.isArray(events)) return null;
    let contextTokens = null;
    let contextWindow = null;
    for (const event of events) {
      const tokens = codexPlusUsageNumber(
        event?.total_tokens
        ?? event?.totalTokens
        ?? event?.context_tokens
        ?? event?.contextTokens,
      );
      const window = codexPlusUsageNumber(
        event?.context_window
        ?? event?.contextWindow
        ?? event?.model_context_window
        ?? event?.modelContextWindow,
      );
      if (tokens != null) contextTokens = tokens;
      if (window > 0) contextWindow = window;
    }
    return contextTokens != null || contextWindow != null
      ? { contextTokens, contextWindow }
      : null;
  }

  function codexPlusUsageTurnSnapshot(turn, now) {
    if (!turn) return null;
    const end = codexPlusUsageTurnEffectiveEnd(turn, now);
    const turnMs = Math.max(0, end - turn.startedAt);
    let decodeMs = turn.decodeMs;
    if (turn.decodeStartedAt != null) decodeMs += Math.max(0, end - turn.decodeStartedAt);
    const intervals = turn.toolIntervals.slice();
    for (const tool of turn.activeTools.values()) {
      if (Number.isFinite(tool?.startedAt)) intervals.push([tool.startedAt, end]);
    }
    const toolMs = codexPlusUsageMergedDuration(intervals);
    const ttftMs = turn.firstTokenAt == null ? null : codexPlusUsageClamp(turn.firstTokenAt - turn.startedAt, 0, turnMs);
    const otherMs = Math.max(0, turnMs - (ttftMs || 0) - decodeMs - toolMs);
    const toolCalls = new Map();
    const addToolCall = (detail, detailEnd = end) => {
      if (!detail) return;
      const id = String(detail.id || `${detail.categoryKey || "other"}:${toolCalls.size}`);
      const categoryKey = String(detail.categoryKey || detail.key || "other");
      const fallback = String(detail.fallback || "");
      const label = String(detail.label || codexPlusUsageToolLabel(categoryKey, fallback)).trim();
      const timed = Number.isFinite(detail.startedAt)
        && Number.isFinite(detailEnd)
        && detailEnd > detail.startedAt;
      let call = toolCalls.get(id);
      if (!call) {
        call = { id, categoryKey, fallback, label, intervals: [], timed: false };
        toolCalls.set(id, call);
      }
      if (!call.label || (timed && !call.timed)) call.label = label || call.label;
      if (timed) {
        call.intervals.push([detail.startedAt, detailEnd]);
        call.timed = true;
      }
    };
    for (const detail of turn.toolDetails) addToolCall(detail, detail.endedAt);
    for (const [id, tool] of turn.activeTools) addToolCall({ ...tool, id }, end);

    const toolGroups = new Map();
    for (const call of toolCalls.values()) {
      const key = `${call.categoryKey}:${call.label}`;
      if (!toolGroups.has(key)) {
        toolGroups.set(key, { ids: new Set(), intervals: [], categoryKey: call.categoryKey, label: call.label });
      }
      const group = toolGroups.get(key);
      group.ids.add(call.id);
      group.intervals.push(...call.intervals);
    }
    const toolDetails = [...toolGroups.values()]
      .map((group) => ({
        categoryKey: group.categoryKey,
        label: group.label,
        count: group.ids.size,
        durationMs: codexPlusUsageMergedDuration(group.intervals),
      }))
      .filter((detail) => detail.count > 0 || detail.durationMs > 0)
      .sort((left, right) => right.durationMs - left.durationMs
        || right.count - left.count
        || left.label.localeCompare(right.label));
    const context = codexPlusUsageContextSnapshot(
      turn,
      codexPlusUsageState.liveContextByThread.get(turn.threadId),
    );
    return {
      averageSpeed: codexPlusUsageDecodeSpeed(turn.measuredOutput, turn.measuredDecodeMs),
      ttftMs,
      decodeMs,
      toolMs,
      otherMs,
      turnMs,
      startedAt: turn.startedAt,
      endedAt: end,
      outputTokens: turn.outputTokens,
      contextPercent: context.percent,
      contextWindow: context.window,
      toolDetails,
      usage: {
        input: turn.inputTokens,
        output: turn.outputTokens,
        cached: turn.cachedInputTokens,
        hitRate: turn.inputTokens > 0 ? Math.min(1, turn.cachedInputTokens / turn.inputTokens) : null,
        total: turn.totalTokens,
      },
      samples: turn.usageSamples,
      completed: turn.completedAt != null,
      status: turn.status,
    };
  }

  function codexPlusUsageHistorySamples(result) {
    const rows = Array.isArray(result?.history) ? result.history : [];
    const samples = [];
    const seen = new Set();
    const cumulatives = new Set();
    for (const row of rows) {
      const observedAt = row?.observed_at_ms ?? Date.parse(row?.observed_at || row?.observedAt || row?.timestamp || row?.created_at || "");
      const usage = codexPlusUsageTokenTotals(row?.usage || row?.tokenUsage || row?.token_usage || row);
      if (!Number.isFinite(observedAt) || !usage) continue;
      const turnId = String(row?.turn_id || row?.turnId || "");
      // 重放或重复的 token_count 会换个时间戳再来一次，认累计值不认时间戳。
      const cumulative = codexPlusUsageNumber(row?.usage?.contextUsed ?? row?.usage?.context_used);
      if (cumulative != null) {
        if (cumulatives.has(cumulative)) continue;
        cumulatives.add(cumulative);
      }
      const key = [observedAt, turnId, usage.input, usage.cached, usage.output, usage.total].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const contextWindow = codexPlusUsageNumber(
        row?.usage?.contextLimit
        ?? row?.usage?.context_limit
        ?? row?.usage?.modelContextWindow
        ?? row?.usage?.model_context_window,
      );
      samples.push({ observedAt, turnId, ...usage, cumulative, contextTokens: usage.total, contextWindow, decodeMs: row.decode_ms });
    }
    return samples.sort((left, right) => left.observedAt - right.observedAt);
  }

  function codexPlusUsageSeedHistoryTurn(threadId) {
    const samples = codexPlusUsageState.historySamples;
    if (!threadId || !samples.length) return;
    const live = codexPlusUsageState.turns.get(threadId);
    const turnId = live && !live.completedAt ? live.turnId : samples[samples.length - 1]?.turnId;
    const attempts = samples.filter((sample) => sample.turnId === turnId);
    if (!turnId || !attempts.length) return;
    const sums = attempts.reduce((total, sample) => ({
      input: total.input + sample.input,
      cached: total.cached + sample.cached,
      output: total.output + sample.output,
      total: total.total + sample.total,
    }), { input: 0, cached: 0, output: 0, total: 0 });
    const previousOutput = live?.turnId === turnId ? live.outputTokens : 0;
    const turn = live?.turnId === turnId
      ? live
      : codexPlusUsageCreateTurn(threadId, turnId, attempts[0].observedAt);
    for (const sample of attempts) {
      codexPlusUsageRecordTurnSpeed(turn, sample.output, sample.decodeMs, sample.cumulative ?? `at:${sample.observedAt}`);
    }
    turn.inputTokens = sums.input;
    turn.cachedInputTokens = sums.cached;
    turn.outputTokens = sums.output;
    turn.totalTokens = sums.total;
    turn.usageSamples = attempts.length;
    turn.totalInputSeen = null;
    turn.totalCachedInputSeen = null;
    turn.totalOutputSeen = null;
    turn.totalTokenSeen = null;
    turn.historySeeded = true;
    turn.lastHistorySample = { ...attempts[attempts.length - 1] };
    turn.skipMatchingUsage = true;
    const latest = attempts[attempts.length - 1];
    if (latest.contextTokens != null) turn.contextTokens = latest.contextTokens;
    if (latest.contextWindow && latest.contextWindow > 0) turn.contextWindow = latest.contextWindow;
    if (!live || live.turnId !== turnId) {
      turn.startedAt = attempts[0].observedAt;
      turn.completedAt = attempts[attempts.length - 1].observedAt;
      turn.lastEventAt = turn.completedAt;
      turn.status = "completed";
    } else {
      if (!turn.observedFromStart && attempts[0].observedAt < turn.startedAt) {
        turn.startedAt = attempts[0].observedAt;
      }
      if (turn.completedAt == null) {
        if (!turn.observedFromStart && !turn.activeTools?.size && turn.decodeStartedAt == null && sums.output >= previousOutput) {
          turn.lastEventAt = Math.max(turn.startedAt, latest.observedAt);
        } else if (latest.observedAt > (turn.lastEventAt || 0)) {
          turn.lastEventAt = latest.observedAt;
        }
      }
    }
    codexPlusUsageRememberTurn(turn);
  }

  function codexPlusUsageBeijingDateTime(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "";
    const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
    const pad = (number) => String(number).padStart(2, "0");
    return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
  }

  function codexPlusUsageBeijingDate(value) {
    if (typeof value !== "string" || !value.trim()) return NaN;
    const normalized = value.length === 16 ? `${value}:00` : value;
    return Date.parse(`${normalized}+08:00`);
  }

  function codexPlusUsageBeijingDayStart(value) {
    const shifted = new Date(value + 8 * 60 * 60 * 1000);
    return Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ) - 8 * 60 * 60 * 1000;
  }

  function codexPlusUsageRangeBounds(range, now = Date.now()) {
    const dayMs = 24 * 60 * 60 * 1000;
    const today = codexPlusUsageBeijingDayStart(now);
    if (range === "today") return { start: today, end: now };
    if (range === "yesterday") return { start: today - dayMs, end: today - 1 };
    if (range === "week") return { start: today - 6 * dayMs, end: now };
    if (range === "custom") {
      const start = codexPlusUsageBeijingDate(codexPlusUsageState.customStart);
      const end = codexPlusUsageBeijingDate(codexPlusUsageState.customEnd);
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
      return { start, end };
    }
    return null;
  }

  function codexPlusUsageIsGlobalRange(range) {
    return range === "today" || range === "yesterday" || range === "week" || range === "custom";
  }

  function codexPlusUsageAbsoluteUrl(value) {
    if (!value) return "";
    try {
      return new URL(String(value), document.baseURI || location.href).href;
    } catch {
      return "";
    }
  }

  function codexPlusUsageCollectAssetUrls() {
    const urls = new Set();
    const push = (value) => {
      const url = codexPlusUsageAbsoluteUrl(value);
      if (url && /\/assets\/.+\.js(?:$|\?)/.test(url)) urls.add(url);
    };
    try {
      document.querySelectorAll?.("script[src],link[href]")?.forEach((node) => {
        push(node?.getAttribute?.("src") || node?.getAttribute?.("href") || "");
      });
    } catch {
      // 页面 DOM 不可用时仍尝试 performance 资源列表。
    }
    try {
      performance.getEntriesByType?.("resource")?.forEach((entry) => push(entry?.name));
    } catch {
      // 旧宿主可能没有 performance 资源条目。
    }
    return [...urls];
  }

  function codexPlusUsageAssetRpcUrls(assetUrl, assetText) {
    const urls = [];
    for (const match of String(assetText || "").matchAll(/(?:\.\/)?rpc-[A-Za-z0-9_-]+\.js/g)) {
      try {
        urls.push(new URL(match[0], assetUrl).href);
      } catch {
        // 忽略无法解析的引用，继续查找下一个。
      }
    }
    return [...new Set(urls)];
  }

  async function codexPlusUsageDiscoverRpcAssetUrls(urls, assetFetch = globalThis.fetch) {
    const candidates = new Set(urls.filter((url) => /\/assets\/rpc-[^/]+\.js(?:$|\?)/.test(url)));
    if (candidates.size) return [...candidates];
    const entryUrls = urls.filter((url) => /\/assets\/(?:index(?:\.client)?-|app-shared-)[^/]+\.js(?:$|\?)/.test(url));
    for (const entryUrl of entryUrls) {
      try {
        const response = await assetFetch?.(entryUrl);
        if (!response?.ok) continue;
        const references = codexPlusUsageAssetRpcUrls(entryUrl, await response.text());
        if (!references.length) continue;
        for (const url of references) candidates.add(url);
        break;
      } catch {
        // 资源读取失败时继续尝试下一个已加载入口。
      }
    }
    if (!candidates.size) {
      // 某些宿主把 appServices 直接挂在共享模块上，直接复用已加载模块即可。
      for (const url of urls) {
        if (/\/assets\/app-shared-[^/]+\.js(?:$|\?)/.test(url)) candidates.add(url);
      }
    }
    return [...candidates];
  }

  async function codexPlusUsageResolveAppServices() {
    const state = codexPlusUsageState;
    if (state.appServicesPromise) return state.appServicesPromise;
    const promise = (async () => {
      const assets = codexPlusUsageCollectAssetUrls();
      const chunks = assets.filter((url) =>
        url.startsWith(window.location.origin + "/assets/") && /^\/assets\/\d+\.[a-f0-9]+\.js$/i.test(new URL(url).pathname));
      for (const url of chunks.reverse()) {
        try {
          const entry = await import(/* @vite-ignore */ url);
          const modules = Object.values(entry.__webpack_require__?.c ?? {});
          const app = modules.find(({ exports }) =>
            typeof exports?.setAppServices === "function" && typeof exports.appServices?.appServer?.request === "function");
          if (app) return app.exports.appServices;
        } catch {
          // 继续查找当前页面已加载的原生 RPC 入口。
        }
      }
      const urls = await codexPlusUsageDiscoverRpcAssetUrls(assets);
      for (const url of urls) {
        try {
          const moduleExports = await import(/* @vite-ignore */ url);
          const services = moduleExports?.appServices;
          if (services?.httpFetch && typeof services.httpFetch.fetch === "function") {
            return services;
          }
        } catch {
          // 继续尝试下一个已加载的 RPC 资源。
        }
      }
      return null;
    })();
    state.appServicesPromise = promise;
    try {
      const services = await promise;
      if (!services && state.appServicesPromise === promise) state.appServicesPromise = null;
      return services;
    } catch (error) {
      if (state.appServicesPromise === promise) state.appServicesPromise = null;
      throw error;
    }
  }

  async function codexPlusUsageRefreshGlobalUsage() {
    const state = codexPlusUsageState;
    const bounds = codexPlusUsageRangeBounds(state.range);
    if (!bounds || state.disposed) return;
    const key = [state.range, bounds.start, state.range === "custom" ? bounds.end : ""].join("/");
    if (state.globalUsageKey === key && state.globalUsagePromise) return;
    if (state.globalUsageKey !== key) state.globalUsageAggregate = null;
    state.globalUsageKey = key;
    state.globalUsageLoading = true;
    state.globalUsageError = "";
    const query = Promise.resolve().then(() => window.codexLauncher.call(
      `/usage-range/${bounds.start}/${bounds.end}`, {},
    ));
    state.globalUsagePromise = query;
    try {
      const usage = await query;
      if (!state.disposed && state.globalUsagePromise === query) state.globalUsageAggregate = usage;
    } catch (error) {
      if (state.globalUsagePromise === query) state.globalUsageError = String(error?.message || error);
    } finally {
      if (!state.disposed && state.globalUsagePromise === query) {
        state.globalUsageLoading = false;
        state.globalUsagePromise = null;
        codexPlusUsageRender(codexPlusUsageTurnSnapshot(state.turns.get(state.threadId), Date.now()));
      }
    }
  }

  function codexPlusUsageSelectedConsumption(snapshot) {
    const state = codexPlusUsageState;
    const labels = codexPlusUsageText().labels;
    const label = labels[state.range] || labels.custom;
    let source = state.globalUsageAggregate;
    if (state.range === "task") {
      source = state.taskUsage;
      if (snapshot?.usage) {
        const turn = state.turns.get(state.threadId);
        const previous = source?.lastTurn === turn?.turnId ? source?.last : null;
        if (snapshot.usage.total > (previous?.total ?? 0)) {
          const totals = {};
          for (const field of ["input", "cached", "output", "total"]) {
            totals[field] = (source?.[field] ?? 0) + snapshot.usage[field] - (previous?.[field] ?? 0);
          }
          source = totals;
        }
      }
    } else if (!codexPlusUsageRangeBounds(state.range)) {
      source = null;
    }
    if (!source) return { label, value: null, usage: null };
    const usage = {
      input: Math.max(0, source.input - source.cached),
      cached: source.cached,
      output: source.output,
      total: source.total,
      hitRate: source.input > 0 ? Math.min(1, source.cached / source.input) : null,
    };
    return { label, value: usage.total, usage };
  }

  function codexPlusUsageTrimMap(map, maximum, keepKey = "") {
    for (const key of map.keys()) {
      if (map.size <= maximum) break;
      if (key !== keepKey) map.delete(key);
    }
  }

  function codexPlusUsageRefreshLiveContext(threadId, force = false) {
    const id = codexPlusUsageNormalizeThreadId(threadId);
    const bridge = window.codexLauncher?.call;
    if (!id || typeof bridge !== "function" || codexPlusUsageState.disposed) {
      return Promise.resolve(false);
    }
    const existing = codexPlusUsageState.liveContextPromises.get(id);
    if (existing) return existing;
    const fetchedAt = codexPlusUsageState.liveContextFetchedAt.get(id) || 0;
    if (!force && Date.now() - fetchedAt < codexPlusUsageLiveContextRefreshMs) {
      return Promise.resolve(false);
    }
    codexPlusUsageState.liveContextFetchedAt.set(id, Date.now());
    const promise = Promise.resolve(bridge("/thread-usage-live", { session_id: id }))
      .then((result) => {
        if (codexPlusUsageState.disposed || result?.status !== "ok") return false;
        const hasLimits = id === codexPlusUsageState.threadId && Array.isArray(result.limits);
        if (hasLimits) codexPlusUsageState.logLimits = result.limits;
        if (result.samples !== codexPlusUsageState.historySamples.length && id === codexPlusUsageState.threadId) {
          void codexPlusUsageLoadHistory(true);
        }
        const live = codexPlusUsageLatestLiveContext(result.events);
        if (!live) return hasLimits;
        const previous = codexPlusUsageState.liveContextByThread.get(id) || {};
        codexPlusUsageState.liveContextByThread.set(id, {
          contextTokens: live.contextTokens ?? previous.contextTokens,
          contextWindow: live.contextWindow > 0 ? live.contextWindow : previous.contextWindow,
        });
        codexPlusUsageTrimMap(codexPlusUsageState.liveContextByThread, codexPlusUsageMaxTurns, id);
        codexPlusUsageTrimMap(codexPlusUsageState.liveContextFetchedAt, codexPlusUsageMaxTurns, id);
        const turn = codexPlusUsageState.turns.get(id);
        if (turn) {
          if (live.contextTokens != null) turn.contextTokens = live.contextTokens;
          if (live.contextWindow > 0) turn.contextWindow = live.contextWindow;
        }
        return true;
      })
      .catch(() => false)
      .finally(() => codexPlusUsageState.liveContextPromises.delete(id));
    codexPlusUsageState.liveContextPromises.set(id, promise);
    return promise;
  }

  async function codexPlusUsageLoadHistory(force = false) {
    const threadId = codexPlusUsageState.threadId;
    if (!threadId || typeof window.codexLauncher?.call !== "function") return;
    const fresh = codexPlusUsageState.historyThreadId === threadId
      && Date.now() - codexPlusUsageState.historyFetchedAt < 15_000;
    if (!force && fresh) return;
    if (codexPlusUsageState.historyPromise) return codexPlusUsageState.historyPromise;
    codexPlusUsageState.historyLoading = true;
    codexPlusUsageState.historyError = "";
    codexPlusUsageRender(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(threadId), Date.now()));
    const task = (async () => {
      try {
        const result = await window.codexLauncher.call("/thread-usage-history", { session_id: threadId });
        if (codexPlusUsageState.disposed || codexPlusUsageState.threadId !== threadId) return;
        const latestSamples = codexPlusUsageHistorySamples(result);
        codexPlusUsageState.historyThreadId = threadId;
        codexPlusUsageState.historySamples = latestSamples;
        const lastTurn = latestSamples.at(-1)?.turnId;
        const sums = { input: 0, cached: 0, output: 0, total: 0 };
        const last = { ...sums };
        for (const sample of latestSamples) {
          for (const field of ["input", "cached", "output", "total"]) {
            sums[field] += sample[field];
            if (sample.turnId === lastTurn) last[field] += sample[field];
          }
          codexPlusUsageRememberSpeed(threadId, sample.output, sample.decodeMs, sample.observedAt);
        }
        codexPlusUsageState.taskUsage = latestSamples.length ? { ...sums, lastTurn, last } : null;
        codexPlusUsageState.historyFetchedAt = Date.now();
        codexPlusUsageSeedHistoryTurn(threadId);
      } catch (error) {
        if (codexPlusUsageState.threadId === threadId) {
          codexPlusUsageState.historyError = String(error?.message || error);
        }
      } finally {
        if (!codexPlusUsageState.disposed) {
          if (codexPlusUsageState.historyPromise === task) {
            codexPlusUsageState.historyLoading = false;
            codexPlusUsageState.historyPromise = null;
          }
          codexPlusUsageRender(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()));
        }
      }
    })();
    codexPlusUsageState.historyPromise = task;
    return task;
  }

  function codexPlusUsageScheduleHistoryRetry(threadId) {
    if (codexPlusUsageState.historyRetryTimer) {
      window.clearTimeout(codexPlusUsageState.historyRetryTimer);
    }
    codexPlusUsageState.historyRetryTimer = window.setTimeout(() => {
      codexPlusUsageState.historyRetryTimer = 0;
      if (codexPlusUsageState.disposed || codexPlusUsageState.threadId !== threadId) return;
      if (!codexPlusUsageNeedsHistoryRefresh(codexPlusUsageState.turns.get(threadId))) return;
      void codexPlusUsageLoadHistory(true);
    }, 1200);
  }

  function codexPlusUsageComposerCard() {
    const cards = [...document.querySelectorAll("[data-composer-surface-variant]")];
    let fallback = null;
    for (const card of cards) {
      if (!visibleElement(card) || card.closest("[data-codex-plus-ext]")) continue;
      fallback = card;
      if (card.querySelector('.ProseMirror[contenteditable="true"], textarea:not(:disabled):not([readonly]), [role="textbox"][contenteditable="true"]')) {
        return card;
      }
    }
    return fallback;
  }

  function codexPlusUsageThreadId(card) {
    const composerRoot = card?.closest("[data-codex-composer-root]");
    const fromComposer = composerRoot
      ?.querySelector("[data-above-composer-conversation-id]")
      ?.getAttribute("data-above-composer-conversation-id");
    const inThread = composerRoot?.getAttribute("data-composer-placement") === "thread";
    const fromSidebar = inThread
      ? document
        .querySelector('[data-app-action-sidebar-thread-selected="true"][data-app-action-sidebar-thread-id]')
        ?.getAttribute("data-app-action-sidebar-thread-id")
      : null;
    const route = location.pathname + location.hash;
    const fromRoute = route.match(/\/(?:thread|local|t)\/([0-9a-f-]{36})(?:[/?#]|$)/i)?.[1];
    const id = String(fromComposer || fromSidebar || fromRoute || "").replace(/^local:/, "").trim();
    if (id.startsWith("client-new-thread:")) return "";
    return codexPlusUsageNormalizeThreadId(id);
  }

  function codexPlusUsageRememberTurn(turn) {
    if (!turn?.threadId) return;
    codexPlusUsageState.turns.delete(turn.threadId);
    codexPlusUsageState.turns.set(turn.threadId, turn);
    if (codexPlusUsageState.turns.size > codexPlusUsageMaxTurns) {
      codexPlusUsageState.turns.delete(codexPlusUsageState.turns.keys().next().value);
    }
  }

  function codexPlusUsageTurnFor(threadId, turnId, startedAt, reset = false) {
    const previous = codexPlusUsageState.turns.get(threadId);
    if (previous && turnId && previous.turnId === turnId) return previous;
    if (!reset && previous && !turnId) return previous;
    const totalOutputSeen = previous?.totalOutputSeen ?? null;
    const totalUsageSeen = previous
      ? { input: previous.totalInputSeen, cached: previous.totalCachedInputSeen, total: previous.totalTokenSeen }
      : null;
    const turn = codexPlusUsageCreateTurn(threadId, turnId, startedAt, totalOutputSeen, totalUsageSeen);
    codexPlusUsageRememberTurn(turn);
    return turn;
  }

  function codexPlusUsageHandleEvent(method, payload) {
    if (codexPlusUsageState.disposed) return;
    const data = codexPlusUsageEventData(payload);
    if (!codexPlusUsageEventIsLocal(data)) return;
    const threadId = codexPlusUsageEventThreadId(data);
    if (!threadId) return;
    const turnId = codexPlusUsageEventTurnId(data);
    const previous = codexPlusUsageState.turns.get(threadId);
    if (!codexPlusUsageAcceptsTurnEvent(previous, method, turnId)) return;
    const startedAt = method === "turn/started"
      ? (codexPlusUsageNumber(data.turn?.startedAt) || 0) * 1000
      : Date.now();
    let turn = method === "turn/started"
      ? codexPlusUsageTurnFor(threadId, turnId, startedAt || Date.now(), true)
      : codexPlusUsageTurnFor(threadId, turnId, startedAt);
    if (method === "turn/started") turn.observedFromStart = true;
    turn = codexPlusUsageApplyEvent(turn, method, data, Date.now());
    codexPlusUsageRememberTurn(turn);
    if (method === "turn/completed" && codexPlusUsageNeedsHistoryRefresh(turn)) {
      void codexPlusUsageLoadHistory(true);
      codexPlusUsageScheduleHistoryRetry(threadId);
    }
    if (codexPlusUsageState.threadId === threadId) {
      if (method === "turn/completed" && codexPlusUsageIsGlobalRange(codexPlusUsageState.range)) {
        void codexPlusUsageRefreshGlobalUsage();
      }
      codexPlusUsageRender(codexPlusUsageTurnSnapshot(turn, Date.now()));
      codexPlusUsageSchedule(codexPlusUsageActiveTickMs);
    }
  }

  function codexPlusUsageObserveNativeEnvelope(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 4) return;
    if ([value.hostId, value.host_id].some((host) => typeof host === "string" && host !== "local")) return;
    const method = typeof value.method === "string" ? value.method : "";
    if (codexPlusUsageEvents.includes(method)) {
      codexPlusUsageHandleEvent(method, value.params || value);
    }
    for (const key of ["message", "request", "payload", "data", "notification"]) {
      codexPlusUsageObserveNativeEnvelope(value[key], depth + 1);
    }
  }

  function codexPlusUsageNodePlaced(node, card) {
    return node?.isConnected && node.previousElementSibling === card;
  }

  function codexPlusUsageEnsureNode(card) {
    if (!card.parentElement) return null;
    codexPlusUsageState.card = card;
    let node = codexPlusUsageState.node;
    if (codexPlusUsageNodePlaced(node, card)) return node;
    if (!node) {
      node = document.createElement("div");
      node.id = codexPlusUsageStatusLineId;
      node.setAttribute("data-codex-plus-ext", "user-throughput-statusline");
      node.setAttribute("role", "status");
      codexPlusUsageState.node = node;
    }
    card.querySelector("[data-codex-plus-throughput-footer-host]")?.removeAttribute("data-codex-plus-throughput-footer-host");
    card.insertAdjacentElement("afterend", node);
    return node;
  }

  function codexPlusUsageBuild(node) {
    node.textContent = "";
    const speed = document.createElement("button");
    speed.type = "button";
    speed.className = "codex-plus-usage-speed";
    speed.dataset.usage = "speed";
    speed.setAttribute("aria-describedby", codexPlusUsagePopoverId);
    const meter = codexPlusUsageMeterIcon();
    const value = document.createElement("span");
    value.className = "codex-plus-usage-value";
    value.textContent = "-- tok/s";
    const rate = document.createElement("span");
    rate.className = "codex-plus-usage-rate";
    rate.append(meter.svg, value);
    speed.appendChild(rate);
    const hitRate = document.createElement("span");
    hitRate.className = "codex-plus-usage-hit";
    const hitRateValue = document.createElement("span");
    hitRateValue.textContent = "--";
    hitRate.append(codexPlusUsageFilledIcon(codexPlusUsageHitIconPath, "0 0 1024 1024", 14, 13), hitRateValue);
    hitRate.title = codexPlusUsageText().labels.hitRate;
    speed.appendChild(hitRate);
    const consumption = document.createElement("span");
    consumption.className = "codex-plus-usage-consumption";
    const consumptionValue = document.createElement("span");
    consumptionValue.textContent = "--";
    consumption.append(
      codexPlusUsageStrokeIcon(codexPlusUsageConsumptionIconPath, "0 0 24 24", 14, 13),
      consumptionValue,
    );
    consumption.title = codexPlusUsageText().labels.task;
    speed.appendChild(consumption);
    const quotaGroup = document.createElement("button");
    quotaGroup.type = "button";
    quotaGroup.className = "codex-plus-usage-speed codex-plus-usage-quota";
    quotaGroup.setAttribute("aria-describedby", codexPlusUsagePopoverId);
    const quota = codexPlusUsageText().quotaLabels.map((label) => {
      const item = document.createElement("span");
      const labelNode = document.createElement("span");
      labelNode.setAttribute("data-quota-label", "");
      labelNode.textContent = label;
      const value = document.createElement("b");
      item.append(labelNode, " ", value);
      quotaGroup.appendChild(item);
      return { item, label, value };
    });
    node.append(speed, quotaGroup);
    const parts = {
      quota,
      quotaGroup,
      speed: {
        item: speed,
        value,
        hitRate,
        hitRateValue,
        consumption,
        consumptionValue,
        needle: meter.needle,
      },
    };
    codexPlusUsageState.parts = parts;
    for (const button of [speed, quotaGroup]) {
      const show = () => codexPlusUsageShowPopover(button === quotaGroup);
      button.addEventListener("pointerenter", show);
      button.addEventListener("pointerleave", codexPlusUsageHidePopoverSoon);
      button.addEventListener("focus", show);
      button.addEventListener("blur", codexPlusUsageHidePopoverSoon);
      button.addEventListener("click", show);
    }
    return parts;
  }

  function codexPlusUsageBuildPopover() {
    if (codexPlusUsageState.popover) return codexPlusUsageState.popoverParts;
    const popover = document.createElement("div");
    popover.id = codexPlusUsagePopoverId;
    popover.dataset.codexPlusExt = "user-throughput-statusline";
    popover.setAttribute("role", "dialog");
    popover.hidden = true;
    popover.innerHTML = `
      <div class="codex-plus-panel codex-plus-forecast">
        <header></header>
        <div data-role="windows"></div>
      </div>
      <div class="codex-plus-panel codex-plus-speed">
        <section>
          <header><span data-label="title"></span><strong data-role="value"></strong></header>
          <div class="speed-line"><span data-label="averageSpeed"></span><span data-role="average-value"></span></div>
        </section>
        <section data-role="context-section">
          <header><span data-label="context"></span><small data-field="contextSize"></small><strong data-field="context"></strong></header>
          <div class="usage-track" aria-hidden="true"><span data-role="context-fill"></span></div>
        </section>
        <section>
          <button type="button" class="speed-line" data-role="token-toggle" aria-expanded="false">
            <span data-role="consumption-label"></span><span data-field="consumption"></span>
          </button>
          <div class="codex-plus-throughput-popover-panel" data-role="range-panel" hidden>
            <div class="codex-plus-throughput-presets">
              <button class="codex-plus-throughput-preset" type="button" data-range="task" data-label="presetTask" aria-pressed="true"></button>
              <button class="codex-plus-throughput-preset" type="button" data-range="today" data-label="presetToday" aria-pressed="false"></button>
              <button class="codex-plus-throughput-preset" type="button" data-range="yesterday" data-label="presetYesterday" aria-pressed="false"></button>
              <button class="codex-plus-throughput-preset" type="button" data-range="week" data-label="presetWeek" aria-pressed="false"></button>
            </div>
            <label class="codex-plus-throughput-time"><span data-label="start"></span><input type="datetime-local" step="60" data-role="custom-start"></label>
            <label class="codex-plus-throughput-time"><span data-label="end"></span><input type="datetime-local" step="60" data-role="custom-end"></label>
          </div>
          <div class="speed-line"><span data-label="input"></span><span data-field="input"></span></div>
          <div class="speed-line"><span data-label="output"></span><span data-field="output"></span></div>
          <div class="speed-line"><span data-label="cacheRead"></span><span data-field="cacheRead"></span></div>
          <div class="speed-line"><span data-label="hitRate"></span><span data-field="hitRate"></span></div>
        </section>
        <section>
          <header><span data-label="totalCalls"></span><span data-field="totalCalls"></span></header>
          <div class="speed-line"><span data-label="turnCalls"></span><span data-field="turnCalls"></span></div>
          <div class="speed-line"><span data-label="turns"></span><span data-field="turns"></span></div>
          <button type="button" class="speed-line" data-role="tool-toggle" aria-expanded="false">
            <span data-label="tool"></span><span data-field="tool"></span>
          </button>
          <div class="codex-plus-throughput-popover-panel" data-role="tool-panel" hidden></div>
        </section>
      </div>
    `;
    document.body.appendChild(popover);
    const labels = popover.querySelectorAll("[data-label]");
    const text = codexPlusUsageText();
    labels.forEach((label) => {
      const key = label.getAttribute("data-label");
      label.textContent = text.labels[key] || key;
    });
    const parts = {
      popover,
      forecast: popover.querySelector(".codex-plus-forecast"),
      value: popover.querySelector('[data-role="value"]'),
      averageValue: popover.querySelector('[data-role="average-value"]'),
      contextSection: popover.querySelector('[data-role="context-section"]'),
      contextFill: popover.querySelector('[data-role="context-fill"]'),
      toolToggle: popover.querySelector('[data-role="tool-toggle"]'),
      toolPanel: popover.querySelector('[data-role="tool-panel"]'),
      tokenToggle: popover.querySelector('[data-role="token-toggle"]'),
      tokenPanel: popover.querySelector('[data-role="range-panel"]'),
      consumptionLabel: popover.querySelector('[data-role="consumption-label"]'),
      presets: [...popover.querySelectorAll("[data-range]")],
      customStart: popover.querySelector('[data-role="custom-start"]'),
      customEnd: popover.querySelector('[data-role="custom-end"]'),
      fields: Object.fromEntries([...popover.querySelectorAll("[data-field]")].map((node) => [node.dataset.field, node])),
    };
    const now = new Date();
    now.setMinutes(0, 0, 0);
    const initialStart = new Date(now.getTime() - 4 * 60 * 60 * 1000);
    if (!codexPlusUsageState.customStart) codexPlusUsageState.customStart = codexPlusUsageBeijingDateTime(initialStart);
    if (!codexPlusUsageState.customEnd) codexPlusUsageState.customEnd = codexPlusUsageBeijingDateTime(now);
    parts.customStart.value = codexPlusUsageState.customStart;
    parts.customEnd.value = codexPlusUsageState.customEnd;
    parts.customStart.setAttribute("aria-label", text.labels.start);
    parts.customEnd.setAttribute("aria-label", text.labels.end);
    parts.toolToggle.addEventListener("click", () => {
      codexPlusUsageState.toolExpanded = !codexPlusUsageState.toolExpanded;
      codexPlusUsageUpdatePopover(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()));
    });
    parts.tokenToggle.addEventListener("click", () => {
      codexPlusUsageState.tokenExpanded = !codexPlusUsageState.tokenExpanded;
      if (codexPlusUsageState.tokenExpanded && codexPlusUsageState.range !== "task") void codexPlusUsageLoadHistory();
      codexPlusUsageUpdatePopover(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()));
    });
    for (const button of parts.presets) {
      button.addEventListener("click", () => {
        codexPlusUsageState.range = button.dataset.range || "task";
        if (codexPlusUsageIsGlobalRange(codexPlusUsageState.range)) {
          void codexPlusUsageRefreshGlobalUsage();
        }
        codexPlusUsageUpdatePopover(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()));
      });
    }
    const updateCustomRange = () => {
      codexPlusUsageState.range = "custom";
      codexPlusUsageState.customStart = parts.customStart.value;
      codexPlusUsageState.customEnd = parts.customEnd.value;
      void codexPlusUsageRefreshGlobalUsage();
      codexPlusUsageUpdatePopover(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()));
    };
    parts.customStart.addEventListener("change", updateCustomRange);
    parts.customEnd.addEventListener("change", updateCustomRange);
    popover.addEventListener("pointerenter", () => {
      clearTimeout(codexPlusUsageState.hideTimer);
      codexPlusUsageState.hideTimer = 0;
    });
    popover.addEventListener("pointerleave", () => codexPlusUsageHidePopoverSoon());
    codexPlusUsageState.popover = popover;
    codexPlusUsageState.popoverParts = parts;
    popover.dataset.theme = codexPlusUsageState.theme;
    return parts;
  }

  function codexPlusUsageFormatDuration(value) {
    const text = codexPlusUsageText();
    if (!Number.isFinite(value)) return text.unavailable;
    const seconds = Math.max(0, value) / 1000;
    if (seconds > 0 && seconds < 0.1) return `<0.1 ${text.seconds}`;
    if (seconds < 10) return `${seconds.toFixed(1)} ${text.seconds}`;
    const rounded = Math.round(seconds);
    if (rounded < 60) return `${rounded} ${text.seconds}`;
    const minutes = Math.floor(rounded / 60);
    const remainder = String(rounded % 60).padStart(2, "0");
    return `${minutes} ${text.minutes} ${remainder} ${text.seconds}`;
  }

  function codexPlusUsageFormatCount(value) {
    return Number.isFinite(value) ? Math.max(0, Math.round(value)).toLocaleString() : codexPlusUsageText().unavailable;
  }

  function codexPlusUsageFormatPercent(value) {
    return Number.isFinite(value) ? `${(Math.max(0, value) * 100).toFixed(1)}%` : codexPlusUsageText().unavailable;
  }

  function codexPlusUsageFormatCompactTokens(value) {
    if (!Number.isFinite(value) || value < 0) return codexPlusUsageText().unavailable;
    const tokens = Math.round(value);
    if (tokens < 1000) return String(tokens);
    if (tokens >= 999_950_000) return `${Number((tokens / 1_000_000_000).toFixed(1))}B`;
    if (tokens >= 999_950) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
    return `${Number((tokens / 1_000).toFixed(1))}K`;
  }

  function codexPlusUsageRenderToolDetails(snapshot) {
    const parts = codexPlusUsageState.popoverParts;
    if (!parts) return;
    parts.toolPanel.hidden = !codexPlusUsageState.toolExpanded;
    parts.toolToggle.setAttribute("aria-expanded", String(codexPlusUsageState.toolExpanded));
    if (!codexPlusUsageState.toolExpanded) return;
    const text = codexPlusUsageText();
    const details = Array.isArray(snapshot?.toolDetails) ? snapshot.toolDetails : [];
    parts.toolPanel.textContent = "";
    if (!details.length) {
      const empty = document.createElement("div");
      empty.className = "codex-plus-throughput-tool-row";
      empty.textContent = text.labels.toolEmpty;
      parts.toolPanel.appendChild(empty);
      return;
    }
    for (const detail of details.slice(0, 16)) {
      const row = document.createElement("div");
      row.className = "codex-plus-throughput-tool-row";
      const label = document.createElement("span");
      label.textContent = detail.label;
      const duration = document.createElement("span");
      const summary = [
        text.labels.toolCalls(detail.count),
        detail.durationMs > 0 ? codexPlusUsageFormatDuration(detail.durationMs) : "",
      ].filter(Boolean).join(" · ");
      duration.textContent = summary;
      row.append(label, duration);
      parts.toolPanel.appendChild(row);
    }
  }

  function codexPlusUsageRenderCalls(snapshot) {
    const { historySamples, turns, threadId, popoverParts } = codexPlusUsageState;
    const calls = new Map();
    for (const sample of historySamples) {
      const key = sample.turnId || sample.observedAt;
      calls.set(key, (calls.get(key) || 0) + 1);
    }
    if (snapshot) {
      const key = turns.get(threadId)?.turnId || "live";
      calls.set(key, Math.max(calls.get(key) || 0, snapshot.samples || 0));
    }
    const total = [...calls.values()].reduce((sum, count) => sum + count, 0);
    const { fields } = popoverParts;
    fields.turnCalls.textContent = codexPlusUsageFormatCount(snapshot?.samples);
    fields.turns.textContent = codexPlusUsageFormatCount(calls.size);
    fields.totalCalls.textContent = codexPlusUsageFormatCount(total);
  }

  function codexPlusUsageRememberSpeed(threadId, output, decodeMs, at) {
    const speeds = codexPlusUsageState.lastSpeeds;
    if (at <= (speeds.get(threadId)?.at ?? 0)) return;
    const speed = codexPlusUsageMeasuredSpeed(output, decodeMs);
    if (speed == null) return;
    speeds.set(threadId, { speed, at });
    codexPlusUsageTrimMap(speeds, codexPlusUsageMaxTurns, threadId);
  }

  function codexPlusUsageLastCallSpeed() {
    const state = codexPlusUsageState;
    return state.lastSpeeds.get(state.threadId)?.speed ?? null;
  }

  function codexPlusUsageUpdateForecast(parts) {
    const state = codexPlusUsageState;
    const quota = codexPlusUsageQuotaSnapshot();
    const text = codexPlusUsageText();
    const labels = text.forecast;
    const resets = quota.map((entry) => entry?.resetsAt);
    const sameCycle = state.forecast && resets.every((at, i) =>
      at === state.forecast.resets[i] || codexPlusUsageSameReset(at, state.forecast.resets[i]));
    if (quota.some(Boolean) && (!sameCycle || Date.now() >= state.forecast.refreshAt)) {
      const forecast = { resets, refreshAt: Infinity, rows: sameCycle ? state.forecast.rows : null };
      state.forecast = forecast;
      codexPlusUsageLoadForecast(quota)
        .then((rows) => { forecast.rows = rows; })
        .catch(() => { forecast.rows = quota.map(() => ({ error: "offline" })); })
        .finally(() => {
          if (state.disposed || state.forecast !== forecast) return;
          forecast.refreshAt = Date.now() + (forecast.rows.some((row) => row?.error) ? 15_000 : 60_000);
          if (!parts.popover.hidden && parts.popover.dataset.view === "quota") {
            codexPlusUsageUpdateForecast(parts);
            codexPlusUsagePositionPopover();
          }
        });
    }
    const rows = state.forecast?.rows;
    parts.popover.setAttribute("aria-label", labels.title);
    const fingerprint = JSON.stringify([quota, rows]);
    if (parts.forecastFingerprint === fingerprint) return;
    parts.forecastFingerprint = fingerprint;
    const percent = (value) => `${Number(value.toFixed(1))}%`;
    const formatUsd = (value, partial) => {
      if (value == null) return "—";
      if (value > 0 && value < 0.01) return partial ? "&gt;$0.00" : "&lt;$0.01";
      return `${partial ? "≥" : ""}$${value.toFixed(2)}`;
    };
    const sections = quota.map((limit, i) => {
      if (!limit) return "";
      const row = rows?.[i];
      const remaining = limit.remaining;
      const level = remaining <= 20 ? "low" : remaining <= 40 ? "warn" : "healthy";
      const reset = limit.resetsAt ? text.quotaReset(new Date(limit.resetsAt * 1000).toLocaleString(undefined, {
        month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
      })) : "";
      const line = (label, usage, fraction = 1, hint = "") => {
        const tokens = fraction === 0 ? "0" : usage?.tokens != null ? codexPlusUsageFormatCompactTokens(usage.tokens * fraction) : "—";
        const usd = fraction === 0 ? 0 : usage?.dollars != null ? usage.dollars * fraction : null;
        const name = label.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
        return `<div class="quota-line"><span>${name}${hint ? `<small>${hint}</small>` : ""}</span><span>${tokens}</span><span>${formatUsd(usd, usage?.partial)}</span></div>`;
      };
      const spent = row?.spent;
      const message = !rows ? text.labels.loading : labels[row?.error] || labels.waiting;
      return `<section data-level="${level}">
        <header>${labels.windows[i]}<small>${reset}</small><strong>${percent(remaining)}</strong></header>
        <div class="usage-track"><span style="width:${remaining}%"></span></div>
        ${row?.tokens || remaining === 0
          ? line(labels.left, row, remaining / 100) + line(labels.total, row, 1, labels[row?.basis])
          : ""}
        ${!row?.tokens ? `<small>${message}</small>` : ""}
        ${spent ? `<div class="quota-spent">
          ${line(labels.spent, spent, 1, percent(100 - remaining))}
          ${spent.models.map((model) => line(model.name || labels.unknown, model)).join("")}
        </div>` : ""}
        ${row?.history?.length ? `<div class="quota-spent">
          <table class="quota-history">
            <thead><tr><th>${labels.history}</th><th>${labels.used}</th><th>${labels.tokens}</th><th>${labels.cost}</th></tr></thead>
            <tbody>${row.history.map((week) => {
              const end = new Date(week.reset * 1000);
              const time = end.toLocaleString(undefined, {
                month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
              });
              return `<tr><td title="${text.quotaReset(end.toLocaleString())}">${time}</td>
                <td>${percent(week.used)}</td><td>${codexPlusUsageFormatCompactTokens(week.tokens)}</td>
                <td>${formatUsd(week.dollars, week.partial)}</td></tr>`;
            }).join("")}</tbody>
          </table>
        </div>` : ""}
      </section>`;
    }).join("");
    parts.forecast.querySelector("header").textContent = labels.title;
    parts.forecast.querySelector('[data-role="windows"]').innerHTML = sections || labels.missing;
  }

  function codexPlusUsageUpdatePopover(snapshot) {
    const parts = codexPlusUsageState.popoverParts;
    if (!parts) return;
    if (parts.popover.dataset?.view === "quota") {
      if (!parts.popover.hidden) codexPlusUsageUpdateForecast(parts);
      return;
    }
    const text = codexPlusUsageText();
    const unavailable = text.unavailable;
    const speed = codexPlusUsageLastCallSpeed();
    const value = text.speed(speed == null ? unavailable : codexPlusUsageFormatSpeed(speed));
    parts.value.textContent = value;
    parts.averageValue.textContent = snapshot?.averageSpeed == null
      ? unavailable
      : text.speed(codexPlusUsageFormatSpeed(snapshot.averageSpeed));
    const context = codexPlusUsageContextSnapshot(
      codexPlusUsageState.turns.get(codexPlusUsageState.threadId),
      codexPlusUsageState.liveContextByThread.get(codexPlusUsageState.threadId),
    );
    parts.contextFill.style.width = `${context.percent == null ? 0 : context.percent}%`;
    parts.fields.context.textContent = context.percent == null ? unavailable : codexPlusUsageFormatPercent(context.percent / 100);
    parts.fields.contextSize.textContent = context.window > 0
      ? `${codexPlusUsageFormatCompactTokens(context.tokens)} / ${codexPlusUsageFormatCompactTokens(context.window)}`
      : "";
    parts.contextSection.dataset.level =
      context.percent >= 80 ? "low" : context.percent >= 60 ? "warn" : "healthy";
    parts.fields.context.title = context.window > 0
      ? `${text.labels.contextWindow} ${codexPlusUsageFormatCount(context.window)}`
      : "";
    parts.toolToggle.disabled = !snapshot?.toolDetails?.length;
    parts.fields.tool.textContent = codexPlusUsageFormatDuration(snapshot?.toolMs);
    const consumption = codexPlusUsageSelectedConsumption(snapshot);
    const usage = consumption.usage;
    parts.fields.input.textContent = codexPlusUsageFormatCompactTokens(usage?.input);
    parts.fields.output.textContent = codexPlusUsageFormatCompactTokens(usage?.output);
    parts.fields.cacheRead.textContent = codexPlusUsageFormatCompactTokens(usage?.cached);
    parts.fields.hitRate.textContent = codexPlusUsageFormatPercent(usage?.hitRate);
    const globalRange = codexPlusUsageState.range !== "task";
    const consumptionLoading = globalRange
      ? codexPlusUsageState.globalUsageLoading && consumption.value == null
      : codexPlusUsageState.range !== "task" && codexPlusUsageState.historyLoading;
    parts.consumptionLabel.textContent = consumption.label;
    parts.fields.consumption.textContent = consumptionLoading
      ? text.labels.loading
      : codexPlusUsageFormatCount(consumption.value);
    parts.fields.consumption.title = (globalRange ? codexPlusUsageState.globalUsageError : codexPlusUsageState.historyError)
      || text.labels.localUsage;
    parts.tokenToggle.setAttribute("aria-expanded", String(codexPlusUsageState.tokenExpanded));
    parts.tokenPanel.hidden = !codexPlusUsageState.tokenExpanded;
    for (const button of parts.presets) {
      button.setAttribute("aria-pressed", String(button.dataset.range === codexPlusUsageState.range));
    }
    if (codexPlusUsageState.range !== "custom") {
      const taskStartedAt = codexPlusUsageState.range === "task"
        ? codexPlusUsageUuidV7Timestamp(codexPlusUsageState.threadId) ?? snapshot?.startedAt
        : null;
      const bounds = codexPlusUsageState.range === "task"
        ? (taskStartedAt != null
          ? { start: taskStartedAt, end: snapshot?.endedAt ?? Date.now() }
          : null)
        : codexPlusUsageRangeBounds(codexPlusUsageState.range);
      if (bounds) {
        codexPlusUsageState.customStart = codexPlusUsageBeijingDateTime(bounds.start);
        codexPlusUsageState.customEnd = codexPlusUsageBeijingDateTime(bounds.end);
      }
    }
    if (document.activeElement !== parts.customStart) parts.customStart.value = codexPlusUsageState.customStart;
    if (document.activeElement !== parts.customEnd) parts.customEnd.value = codexPlusUsageState.customEnd;
    codexPlusUsageRenderToolDetails(snapshot);
    codexPlusUsageRenderCalls(snapshot);
    parts.popover.setAttribute("aria-label", `${text.labels.title}：${value}，${parts.fields.context.textContent}`);
    if (!parts.popover.hidden) codexPlusUsagePositionPopover();
  }

  function codexPlusUsagePopoverAnchor() {
    const { popover, parts } = codexPlusUsageState;
    return popover?.dataset.view === "quota" ? parts?.quotaGroup : parts?.speed?.item;
  }

  function codexPlusUsagePositionPopover() {
    const popover = codexPlusUsageState.popover;
    const anchor = codexPlusUsagePopoverAnchor();
    if (!popover || popover.hidden || !anchor) return;
    const anchorRect = anchor.getBoundingClientRect();
    const cardRect = codexPlusUsageState.card?.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const margin = 8;
    const left = codexPlusUsageClamp(
      anchorRect.left + anchorRect.width / 2 - popoverRect.width / 2,
      12,
      Math.max(12, window.innerWidth - popoverRect.width - 12),
    );
    const aboveComposer = cardRect ? cardRect.top - popoverRect.height - margin : Number.NEGATIVE_INFINITY;
    const rightOfAnchor = anchorRect.right + margin;
    if (aboveComposer >= 12) {
      popover.style.left = `${left}px`;
      popover.style.top = "auto";
      popover.style.bottom = `${Math.max(12, window.innerHeight - cardRect.top + margin)}px`;
      return;
    }
    let top;
    if (rightOfAnchor + popoverRect.width <= window.innerWidth - 12) {
      top = anchorRect.top;
    } else {
      top = anchorRect.top - popoverRect.height - margin;
    }
    if (rightOfAnchor + popoverRect.width <= window.innerWidth - 12 && aboveComposer < 12) {
      popover.style.left = `${rightOfAnchor}px`;
    } else {
      popover.style.left = `${left}px`;
    }
    popover.style.bottom = "auto";
    popover.style.top = `${Math.max(12, top)}px`;
  }

  function codexPlusUsageShowPopover(quota = false) {
    if (!codexPlusUsageEnabled()) return;
    clearTimeout(codexPlusUsageState.hideTimer);
    codexPlusUsageState.hideTimer = 0;
    if (!quota) {
      if (codexPlusUsageState.historyThreadId !== codexPlusUsageState.threadId) void codexPlusUsageLoadHistory();
      void codexPlusUsageRefreshGlobalUsage();
    }
    const parts = codexPlusUsageBuildPopover();
    parts.popover.dataset.view = quota ? "quota" : "speed";
    parts.popover.hidden = false;
    codexPlusUsageUpdatePopover(
      codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(codexPlusUsageState.threadId), Date.now()),
    );
    codexPlusUsagePositionPopover();
  }

  function codexPlusUsagePopoverHoverZone() {
    const popover = codexPlusUsageState.popover;
    const anchor = codexPlusUsagePopoverAnchor();
    if (!popover || popover.hidden || !anchor) return null;
    const anchorRect = anchor.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    return {
      left: Math.min(anchorRect.left, popoverRect.left),
      right: Math.max(anchorRect.right, popoverRect.right),
      top: Math.min(anchorRect.top, popoverRect.top),
      bottom: Math.max(anchorRect.bottom, popoverRect.bottom),
    };
  }

  function codexPlusUsagePointInRect(x, y, rect) {
    return !!rect && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
  }

  function codexPlusUsageHidePopoverSoon() {
    clearTimeout(codexPlusUsageState.hideTimer);
    codexPlusUsageState.hideTimer = window.setTimeout(() => {
      codexPlusUsageState.hideTimer = 0;
      const popover = codexPlusUsageState.popover;
      if (!popover || popover.hidden) return;
      // 只看指针：焦点留在面板里不再等于“还在用面板”，否则面板会永久卡在屏幕上。
      if (popover.matches(":hover")) return;
      popover.hidden = true;
    }, codexPlusUsagePopoverHideMs);
  }

  // 药丸与面板之间的空隙也算悬停区，慢速上移不会被提前隐藏。
  function codexPlusUsagePopoverPointerMove(event) {
    const popover = codexPlusUsageState.popover;
    if (!popover || popover.hidden || !event) return;
    if (codexPlusUsagePointInRect(event.clientX, event.clientY, codexPlusUsagePopoverHoverZone())) {
      clearTimeout(codexPlusUsageState.hideTimer);
      codexPlusUsageState.hideTimer = 0;
      return;
    }
    if (!codexPlusUsageState.hideTimer) codexPlusUsageHidePopoverSoon();
  }

  function codexPlusUsageHidePopover() {
    clearTimeout(codexPlusUsageState.hideTimer);
    codexPlusUsageState.hideTimer = 0;
    if (codexPlusUsageState.popover) codexPlusUsageState.popover.hidden = true;
  }

  function codexPlusUsageHide() {
    if (codexPlusUsageState.node) codexPlusUsageState.node.dataset.hidden = "true";
    codexPlusUsageHidePopover();
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsageShow(node) {
    if (node.dataset.hidden !== "true") return;
    node.dataset.hidden = "false";
    codexPlusUsageState.lastFingerprint = "";
  }

  function codexPlusUsageRenderFingerprint(snapshot, context) {
    if (!snapshot) {
      const consumption = codexPlusUsageSelectedConsumption(null);
      const usage = consumption.usage;
      return [
        "empty",
        context.percent,
        context.window,
        usage?.input,
        usage?.output,
        usage?.cached,
        usage?.hitRate,
        usage?.source,
        consumption.label,
        consumption.value,
        codexPlusUsageState.range,
        codexPlusUsageState.historyLoading,
        codexPlusUsageState.historyError,
        codexPlusUsageState.globalUsageLoading,
        codexPlusUsageState.globalUsageError,
      ].join("|");
    }
    const consumption = codexPlusUsageSelectedConsumption(snapshot);
    const usage = consumption.usage;
    const hitRate = codexPlusUsageFormatPercent(usage?.hitRate);
    const toolDetails = (snapshot.toolDetails || []).map((detail) => `${detail.label}:${detail.durationMs}`).join(",");
    return [
      snapshot.averageSpeed,
      snapshot.turnMs,
      context.percent,
      context.window,
      snapshot.toolMs,
      toolDetails,
      usage?.input,
      usage?.output,
      usage?.cached,
      usage?.hitRate,
      usage?.source,
      hitRate,
      consumption.label,
      consumption.value,
      codexPlusUsageState.range,
      codexPlusUsageState.historyLoading,
      codexPlusUsageState.historyError,
      codexPlusUsageState.globalUsageLoading,
      codexPlusUsageState.globalUsageError,
      codexPlusUsageState.historyFetchedAt,
      codexPlusUsageState.toolExpanded,
      codexPlusUsageState.tokenExpanded,
      snapshot.samples,
      snapshot.completed,
    ].join("|");
  }

  async function codexPlusUsageRequestDesktopQuota(method, params) {
    const state = codexPlusUsageState;
    const appServer = (await codexPlusUsageResolveAppServices())?.appServer;
    if (state.disposed) return null;
    if (!appServer) throw new Error("Codex app-server client unavailable");

    const id = "token-pulse-quota-" + crypto.randomUUID();
    const timeoutMs = 8_000;
    return new Promise((resolve, reject) => {
      const receive = (reply) => {
        if (reply?.type !== "mcp-response" || reply.hostId !== "local" || reply.message?.id !== id) return;
        cleanup();
        if (reply.message.error) reject(new Error("Codex account quota request failed"));
        else resolve(reply.message.result);
      };
      const onMessage = (event) => {
        if (event.source === window && event.origin === window.location.origin) receive(event.data);
      };
      const cleanup = () => {
        window.clearTimeout(timer);
        window.removeEventListener("message", onMessage, true);
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error("Codex account quota request timed out"));
      }, timeoutMs + 1000);
      window.addEventListener("message", onMessage, true);
      Promise.resolve().then(() => appServer.request({
        hostId: "local",
        request: { id, method, params },
        timeoutMs,
      })).then(receive, (error) => {
        cleanup();
        reject(error);
      });
    });
  }

  async function codexPlusUsageRefreshQuota() {
    const state = codexPlusUsageState;
    if (Date.now() < state.quotaRefreshAt) return;

    state.quotaRefreshAt = Infinity;
    let limits = [];
    let refreshMs = 60_000;
    try {
      const result = await codexPlusUsageRequestDesktopQuota("account/rateLimits/read", { excludeResetCreditDetails: true });
      limits = [result?.rateLimitsByLimitId?.codex, result?.rateLimits]
        .filter((limit) => limit && (!limit.limitId || limit.limitId === "codex"))
        .flatMap((limit) => [limit.primary, limit.secondary]);
    } catch {
      state.appServicesPromise = null;
      refreshMs = 15_000;
    }

    if (state.disposed) return;
    state.quotaRefreshAt = Date.now() + refreshMs;
    state.nativeLimits = limits;
    codexPlusUsageRender(codexPlusUsageTurnSnapshot(state.turns.get(state.threadId), Date.now()));
  }

  // 同一周期的额度上报时间可能相差一两秒。
  function codexPlusUsageSameReset(a, b) {
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 2;
  }

  // Models.dev OpenAI 标准价快照（2026-12-28），每百万 Token 的普通输入、缓存读取、输出、30 分钟写入美元价。
  const codexPlusUsageBasePrices = {
    "gpt-5.1": [1.25, 0.125, 10],
    "gpt-5.2": [1.75, 0.175, 14],
    "gpt-5.3-codex": [1.75, 0.175, 14],
    "gpt-5.4": [2.5, 0.25, 15],
    "gpt-5.4-mini": [0.75, 0.075, 4.5],
    "gpt-5.5": [5, 0.5, 30],
    "gpt-5.6": [5, 0.5, 30, 6.25],
    "gpt-5.6-sol": [5, 0.5, 30, 6.25],
    "gpt-5.6-terra": [2, 0.2, 12, 2.5],
    "gpt-6-astra": [10, 1, 50, 12.5],
    "gpt-6-sol": [2, 0.2, 10, 2.5],
    "gpt-6-luna": [0.1, 0.01, 0.5, 0.125],
    "gpt-6.1-sol": [2, 0.1, 10, 2.5],
    "gpt-6.1-terra": [1, 0.05, 5, 1.25],
    "gpt-6.2-sol": [2, 0.1, 10, 2.5],
    "gpt-6.2-astra": [8, 0.4, 40, 10],
    "gpt-6.3-astra": [8, 0.4, 40, 10],
  };

  async function codexPlusUsagePrices() {
    const state = codexPlusUsageState;
    const key = "tokenlens-openai-prices-v1";
    if (!state.prices) {
      state.prices = { ...codexPlusUsageBasePrices };
      try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (saved?.prices) {
          Object.assign(state.prices, saved.prices);
          state.priceRefreshAt = saved.at + 86_400_000;
        }
      } catch {}
    }
    if (Date.now() < state.priceRefreshAt) return state.prices;
    state.priceRefreshAt = Date.now() + 3_600_000;
    try {
      const response = await fetch("https://models.dev/experimental/v2.0/providers/openai.json", {
        credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) return state.prices;
      const catalog = await response.json();
      const prices = {};
      for (const [id, model] of Object.entries(catalog.models)) {
        if (!id.startsWith("gpt-")) continue;
        const { input, output } = model.cost?.text || {};
        const rates = [input?.price, input?.cache?.read, output?.price, input?.cache?.write?.["30m"] ?? input?.price];
        if (!rates.every((value) => Number.isFinite(value) && value > 0)) continue;
        prices[id] = rates;
        const longInput = input.overrides?.find((tier) => tier.when?.context?.gt === 272000);
        const longOutput = output.overrides?.find((tier) => tier.when?.context?.gt === 272000);
        if (longInput?.price > 0 && longInput.cache?.read > 0 && longOutput?.price > 0) {
          prices[id + ":long"] = [longInput.price, longInput.cache?.read, longOutput.price,
            longInput.cache?.write?.["30m"] ?? longInput.price];
        }
      }
      Object.assign(state.prices, prices);
      state.priceRefreshAt = Date.now() + 86_400_000;
      localStorage.setItem(key, JSON.stringify({ at: Date.now(), prices }));
    } catch {
      // 网络受限时使用上一次成功查询的价格或内置快照。
    }
    return state.prices;
  }

  function codexPlusUsageRequestCost(row, prices) {
    const model = row.model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
    const base = prices[model];
    if (!Array.isArray(base)) return null;
    let [input, read, output, write = input] = base;
    if (row.long) {
      const tier = prices[model + ":long"];
      if (tier) [input, read, output, write] = tier;
      else if (Object.hasOwn(codexPlusUsageBasePrices, model) && !["gpt-5.1", "gpt-5.2", "gpt-5.3-codex", "gpt-5.4-mini"].includes(model)) {
        input *= 2;
        read *= 2;
        write *= 2;
        output *= 1.5;
      }
    }
    const regular = Math.max(0, row.input - row.cached - row.write);
    const cost = (regular * input + row.cached * read + row.write * write + row.output * output) / 1_000_000;
    return Number.isFinite(cost) && cost > 0 ? cost : null;
  }

  function codexPlusUsageSumQuota(rows, prices, byModel = false) {
    const models = new Map();
    let tokens = 0, dollars = 0, partial = false;
    for (const row of rows) {
      const cost = codexPlusUsageRequestCost(row, prices);
      tokens += row.total;
      dollars += cost ?? 0;
      if (cost == null) partial = true;
      if (byModel) {
        const model = models.get(row.model) ?? { name: row.model, tokens: 0, dollars: null };
        model.tokens += row.total;
        if (cost != null) model.dollars = (model.dollars ?? 0) + cost;
        models.set(row.model, model);
      }
    }
    const usage = { tokens, dollars: dollars || null, partial };
    if (byModel) usage.models = [...models.values()].sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
    return usage;
  }

  async function codexPlusUsageLoadForecast(quota) {
    const [result, prices] = await Promise.all([
      window.codexLauncher.call("/quota-usage", {}),
      codexPlusUsagePrices(),
    ]);
    const forecast = quota.map((limit, i) => {
      if (!limit) return null;
      const candidates = result.rows.filter((row) => row.minutes === (i ? 10_080 : 300)
        && (!quota[1]?.resetsAt || codexPlusUsageSameReset(row.week, quota[1].resetsAt)));
      let rows = candidates.filter((row) => codexPlusUsageSameReset(row.reset, limit.resetsAt));
      let used = 100 - limit.remaining;
      let basis = used < 5 ? "low" : "";
      if (!i && quota[1]?.resetsAt && limit.resetsAt && (!rows.length || used < 5)) {
        // 仅在同一周额度内借用已结束的短周期，避免跨账号和套餐外推。
        const previous = candidates.filter((row) => row.reset * 1000 <= Date.now() && row.used >= 5);
        const reset = Math.max(...previous.map((row) => row.reset));
        if (Number.isFinite(reset)) {
          rows = candidates.filter((row) => codexPlusUsageSameReset(row.reset, reset));
          used = Math.max(...rows.map((row) => row.used));
          basis = "previous";
        }
      }
      if (!rows.length) return { error: "unmatched" };
      // 本期用量直接取匹配的周记录，即使额度百分比仍为 0 也能显示。
      const usage = codexPlusUsageSumQuota(rows, prices, i === 1);
      const spent = i === 1 ? usage : null;
      if (used <= 0) return spent ? { spent } : null;
      const scale = 100 / used;
      const { tokens, dollars } = usage;
      return { tokens: tokens * scale, dollars: dollars > 0 ? dollars * scale : null, basis, spent };
    });
    if (forecast[1]) {
      const now = Date.now();
      const closed = result.rows.filter((row) => row.minutes === 10_080 && row.reset > 0 && row.reset * 1000 <= now
        && !codexPlusUsageSameReset(row.reset, quota[1].resetsAt)).sort((a, b) => b.reset - a.reset);
      const weeks = [];
      for (const row of closed) {
        let week = weeks.at(-1);
        if (!codexPlusUsageSameReset(row.reset, week?.reset)) {
          week = { reset: row.reset, used: 0, rows: [] };
          weeks.push(week);
        }
        week.rows.push(row);
        week.used = Math.max(week.used, row.used);
      }
      // 尚未扣费时，单次请求上报的临时重置时间可能随请求移动。
      forecast[1].history = weeks
        .filter(({ used, rows }) => used > 0 || rows.some((row) => row.calls > 1))
        .slice(0, 5)
        .map(({ reset, used, rows }) => ({ reset, used, ...codexPlusUsageSumQuota(rows, prices) }));
    }
    return forecast;
  }

  function codexPlusUsageQuotaSnapshot() {
    const { nativeLimits, logLimits } = codexPlusUsageState;
    const now = Date.now();
    const valid = (entry) => Number.isFinite(entry?.usedPercent)
      && (entry.resetsAt == null || entry.resetsAt * 1000 > now);
    const native = nativeLimits.filter(valid);
    const logged = logLimits.filter(valid);
    const nativeWeek = native.find((entry) => entry.windowDurationMins === 10_080);
    const logWeek = logged.find((entry) => entry.windowDurationMins === 10_080);
    const windows = nativeWeek?.resetsAt && logWeek?.resetsAt && !codexPlusUsageSameReset(nativeWeek.resetsAt, logWeek.resetsAt)
      ? native
      : [...native, ...logged];
    return [300, 10_080].map((duration) => {
      const window = windows.find((entry) => entry.windowDurationMins === duration);
      if (!window) return null;
      return {
        remaining: codexPlusUsageClamp(100 - window.usedPercent, 0, 100),
        resetsAt: window.resetsAt,
      };
    });
  }

  function codexPlusUsageRender(snapshot) {
    const node = codexPlusUsageState.node;
    if (!node?.isConnected) return;
    const parts = codexPlusUsageState.parts || codexPlusUsageBuild(node);
    const text = codexPlusUsageText();
    const rate = codexPlusUsageLastCallSpeed();
    const speed = rate == null ? "--" : codexPlusUsageFormatSpeed(rate);
    const consumption = codexPlusUsageSelectedConsumption(snapshot);
    const hitRate = codexPlusUsageFormatPercent(consumption.usage?.hitRate);
    const consumptionText = codexPlusUsageFormatCompactTokens(consumption.value);
    const context = codexPlusUsageContextSnapshot(
      codexPlusUsageState.turns.get(codexPlusUsageState.threadId),
      codexPlusUsageState.liveContextByThread.get(codexPlusUsageState.threadId),
    );
    const quota = codexPlusUsageQuotaSnapshot();
    const fingerprint = codexPlusUsageRenderFingerprint(snapshot, context) + "|" + speed + "|" + JSON.stringify(quota);
    if (fingerprint !== codexPlusUsageState.lastFingerprint) {
      codexPlusUsageState.lastFingerprint = fingerprint;
      parts.speed.value.textContent = text.speed(speed);
      parts.speed.hitRateValue.textContent = hitRate;
      parts.speed.consumptionValue.textContent = consumptionText;
      parts.speed.consumption.title = consumption.label;
      const needleRatio = codexPlusUsageClamp((rate || 0) / codexPlusUsageSpeedPeak, 0, 1);
      parts.speed.needle.style.transform = `rotate(${-75 + needleRatio * 150}deg)`;
      node.dataset.state = snapshot?.completed ? "completed" : "running";
      const remainingLabels = parts.quota.map(({ item, label, value }, index) => {
        const window = quota[index];
        item.hidden = index === 0 && !window;
        if (item.hidden) return null;
        if (!window && quota.some(Boolean)) {
          value.textContent = text.quotaMissing;
          return text.quotaMissingTitle(label);
        }
        const percent = window ? `${Math.round(window.remaining)}%` : text.unavailable;
        const remaining = text.quotaRemaining(label, percent);
        const reset = new Date((window?.resetsAt ?? NaN) * 1000);
        value.textContent = percent;
        return Number.isFinite(reset.getTime())
          ? `${remaining} · ${text.quotaReset(reset.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }))}`
          : remaining;
      }).filter(Boolean);
      parts.quotaGroup?.setAttribute("aria-label", [text.forecast.title, ...remainingLabels].join(", "));
      node.setAttribute("aria-label", `${text.aria}：${text.speed(speed)}，${text.labels.hitRate} ${hitRate}，${consumption.label} ${consumptionText}，${remainingLabels.join("，")}`);
      codexPlusUsageUpdatePopover(snapshot);
    }
    if (!codexPlusUsageState.popover?.hidden) codexPlusUsagePositionPopover();
  }

  function codexPlusUsageEnabled() {
    return !codexPlusUsageState.disposed;
  }

  function codexPlusUsageSyncPlacement() {
    const card = codexPlusUsageEnabled() ? codexPlusUsageComposerCard() : null;
    const threadId = codexPlusUsageThreadId(card);
    if (!card) {
      codexPlusUsageHide();
      codexPlusUsageState.threadId = "";
      return null;
    }
    codexPlusUsageSyncTheme(card);
    const threadChanged = codexPlusUsageState.threadId !== threadId;
    const changed = threadChanged
      || !codexPlusUsageState.node?.isConnected
      || !codexPlusUsageNodePlaced(codexPlusUsageState.node, card);
    const node = codexPlusUsageEnsureNode(card);
    if (!node) return null;
    if (changed) {
      codexPlusUsageState.threadId = threadId;
      codexPlusUsageState.lastFingerprint = "";
      if (threadChanged) {
        codexPlusUsageState.toolExpanded = false;
        codexPlusUsageState.tokenExpanded = false;
        codexPlusUsageState.range = "task";
        codexPlusUsageState.historyThreadId = "";
        codexPlusUsageState.historySamples = [];
        codexPlusUsageState.taskUsage = null;
        codexPlusUsageState.logLimits = [];
        codexPlusUsageState.historyFetchedAt = 0;
        codexPlusUsageState.historyLoading = false;
        codexPlusUsageState.historyError = "";
        codexPlusUsageState.historyPromise = null;
        if (codexPlusUsageState.historyRetryTimer) {
          window.clearTimeout(codexPlusUsageState.historyRetryTimer);
          codexPlusUsageState.historyRetryTimer = 0;
        }
      }
    }
    codexPlusUsageShow(node);
    codexPlusUsageRender(codexPlusUsageTurnSnapshot(codexPlusUsageState.turns.get(threadId), Date.now()));
    return { card, threadId, changed, threadChanged };
  }

  function codexPlusUsageObserve() {
    if (!document.body || typeof MutationObserver !== "function") return;
    const selector = "[data-codex-composer-root], [data-composer-surface-variant], [data-above-composer-conversation-id]";
    codexPlusUsageState.observer = new MutationObserver((records) => {
      const relevant = records.some((record) => {
        if (record.target?.closest?.("[data-codex-plus-ext]")) return false;
        if (record.type === "attributes") return true;
        return [...record.addedNodes, ...record.removedNodes].some((node) =>
          node.nodeType === 1 && !node.matches?.("[data-codex-plus-ext]")
          && (node.matches?.(selector) || node.querySelector?.(selector)));
      });
      if (relevant) codexPlusUsageSchedule(0);
    });
    codexPlusUsageState.observer.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    codexPlusUsageState.observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "data-above-composer-conversation-id", "data-composer-placement",
        "data-app-action-sidebar-thread-selected", "data-app-action-sidebar-thread-id",
      ],
    });
  }

  function codexPlusUsageSchedule(delay) {
    if (codexPlusUsageState.disposed) return;
    clearTimeout(codexPlusUsageState.timer);
    codexPlusUsageState.timer = window.setTimeout(codexPlusUsageTick, delay);
  }

  function codexPlusUsageTick() {
    if (codexPlusUsageState.disposed) return;
    if (!codexPlusUsageEnabled()) {
      codexPlusUsageHide();
      codexPlusUsageSchedule(codexPlusUsageIdleTickMs);
      return;
    }
    const placement = codexPlusUsageSyncPlacement();
    const turn = placement ? codexPlusUsageState.turns.get(placement.threadId) : null;
    codexPlusUsageRender(codexPlusUsageTurnSnapshot(turn, Date.now()));
    if (placement && !document.hidden) void codexPlusUsageRefreshQuota();
    const { popover, forecast, popoverParts } = codexPlusUsageState;
    if (popover && !popover.hidden && !document.hidden && popover.dataset.view === "quota" && Date.now() >= forecast?.refreshAt) {
      codexPlusUsageUpdateForecast(popoverParts);
    }
    if (placement?.threadId) {
      if (placement.threadChanged) {
        void codexPlusUsageLoadHistory();
      }
      void codexPlusUsageRefreshLiveContext(placement.threadId, placement.threadChanged).then((updated) => {
        if (!updated || codexPlusUsageState.disposed || codexPlusUsageState.threadId !== placement.threadId) return;
        codexPlusUsageRender(codexPlusUsageTurnSnapshot(
          codexPlusUsageState.turns.get(placement.threadId),
          Date.now(),
        ));
      });
    }
    const popoverOpen = !codexPlusUsageState.popover?.hidden;
    const now = Date.now();
    const activeTurn = !!turn && turn.completedAt == null
      && ((turn.activeTools?.size || 0) > 0
        || (Number.isFinite(turn.lastEventAt) && now - turn.lastEventAt <= codexPlusUsageStaleTickMs));
    if (placement && !document.hidden && codexPlusUsageIsGlobalRange(codexPlusUsageState.range)) {
      void codexPlusUsageRefreshGlobalUsage();
    }
    codexPlusUsageSchedule(popoverOpen
      ? codexPlusUsageLiveContextRefreshMs
      : activeTurn && !document.hidden
        ? codexPlusUsageActiveTickMs
        : codexPlusUsageIdleTickMs);
  }

  codexPlusUsageInstallStyle();
  codexPlusUsageObserve();
  codexPlusUsageState.nativeMessageHandler = (event) => {
    const nativeLocal = event?.source == null && !event?.origin
      && event?.data?.type === "mcp-notification" && event.data.hostId === "local";
    if (!nativeLocal && event?.source !== window) return;
    if (event?.origin && event.origin !== "null" && event.origin !== window.location.origin) return;
    codexPlusUsageObserveNativeEnvelope(event?.data);
  };
  codexPlusUsageState.nativeViewHandler = (event) => {
    codexPlusUsageObserveNativeEnvelope(event?.detail);
  };
  window.addEventListener("message", codexPlusUsageState.nativeMessageHandler, true);
  window.addEventListener("codex-message-from-view", codexPlusUsageState.nativeViewHandler, true);
  codexPlusUsageState.resizeHandler = () => {
    if (!codexPlusUsageState.popover?.hidden) codexPlusUsagePositionPopover();
  };
  codexPlusUsageState.scrollHandler = codexPlusUsageState.resizeHandler;
  window.addEventListener("resize", codexPlusUsageState.resizeHandler);
  window.addEventListener("scroll", codexPlusUsageState.scrollHandler, true);
  codexPlusUsageState.pointerMoveHandler = codexPlusUsagePopoverPointerMove;
  codexPlusUsageState.pointerDownHandler = (event) => {
    const popover = codexPlusUsageState.popover;
    if (!popover || popover.hidden) return;
    if (popover.contains(event.target) || codexPlusUsageState.node?.contains(event.target)) return;
    codexPlusUsageHidePopover();
  };
  document.addEventListener("pointermove", codexPlusUsageState.pointerMoveHandler, true);
  document.addEventListener("pointerdown", codexPlusUsageState.pointerDownHandler, true);
  codexPlusUsageSyncPlacement();
  codexPlusUsageSchedule(300);
  const runtime = {
    version: codexPlusUsageVersion,
    sync: () => codexPlusUsageSchedule(0),
    dispose() {
      codexPlusUsageState.disposed = true;
      clearTimeout(codexPlusUsageState.timer);
      clearTimeout(codexPlusUsageState.hideTimer);
      clearTimeout(codexPlusUsageState.historyRetryTimer);
      codexPlusUsageState.timer = 0;
      codexPlusUsageState.hideTimer = 0;
      codexPlusUsageState.historyRetryTimer = 0;
      codexPlusUsageState.observer?.disconnect();
      if (codexPlusUsageState.nativeMessageHandler) window.removeEventListener("message", codexPlusUsageState.nativeMessageHandler, true);
      if (codexPlusUsageState.nativeViewHandler) window.removeEventListener("codex-message-from-view", codexPlusUsageState.nativeViewHandler, true);
      if (codexPlusUsageState.resizeHandler) window.removeEventListener("resize", codexPlusUsageState.resizeHandler);
      if (codexPlusUsageState.scrollHandler) window.removeEventListener("scroll", codexPlusUsageState.scrollHandler, true);
      if (codexPlusUsageState.pointerMoveHandler) document.removeEventListener("pointermove", codexPlusUsageState.pointerMoveHandler, true);
      if (codexPlusUsageState.pointerDownHandler) document.removeEventListener("pointerdown", codexPlusUsageState.pointerDownHandler, true);
      codexPlusUsageState.node?.remove();
      codexPlusUsageState.popover?.remove();
      codexPlusUsageState.turns.clear();
      codexPlusUsageState.liveContextByThread.clear();
      codexPlusUsageState.liveContextFetchedAt.clear();
      codexPlusUsageState.liveContextPromises.clear();
      codexPlusUsageState.node = null;
      codexPlusUsageState.card = null;
      codexPlusUsageState.parts = null;
      codexPlusUsageState.popover = null;
      codexPlusUsageState.popoverParts = null;
      codexPlusUsageState.globalUsageLoading = false;
      codexPlusUsageState.globalUsageError = "";
      codexPlusUsageState.globalUsagePromise = null;
      codexPlusUsageState.globalUsageAggregate = null;
      codexPlusUsageState.lastSpeeds.clear();
      codexPlusUsageState.appServicesPromise = null;
      codexPlusUsageState.lastFingerprint = "";

    },
  };


  window.__codexPlusThroughputStatusLineRuntime = runtime;
  if (typeof onDispose === "function") onDispose(() => {
    if (window.__codexPlusThroughputStatusLineRuntime !== runtime) return;
    runtime.dispose();
    document.getElementById(codexPlusUsageStyleId)?.remove();
    delete window.__codexPlusThroughputStatusLineRuntime;
  });
})();
