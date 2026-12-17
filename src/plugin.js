async (key, install) => {
    if (location.protocol !== "app:" || location.host !== "-" || location.pathname !== "/index.html")
        throw Error("Unexpected page");
    if (document.readyState === "loading")
        await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));

    const loaded = window[Symbol.for("CodexLauncher.loaded")] ??= new Set();
    const plugins = window[Symbol.for("CodexLauncher.plugins")] ??= new Map();
    const entry = plugins.get(key) ?? { pending: Promise.resolve() };
    plugins.set(key, entry);

    async function start(script) {
        entry.dispose = undefined;
        await script(dispose => { entry.dispose = dispose; });
        entry.install = script;
        loaded.add(key);
    }

    const task = entry.pending.then(async () => {
        const previous = entry.install;
        if (previous && install && previous.toString() === install.toString()) return;
        await entry.dispose?.();
        entry.dispose = undefined;
        entry.install = undefined;
        loaded.delete(key);
        if (!install) return "已卸载";
        try {
            await start(install);
            return previous ? "已热更新" : "已加载";
        } catch (error) {
            await entry.dispose?.();
            if (previous) await start(previous);
            throw error;
        }
    });
    const pending = task.catch(() => {});
    entry.pending = pending;
    try {
        return await task;
    } finally {
        if (!entry.install && entry.pending === pending) plugins.delete(key);
    }
}
