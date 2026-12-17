(() => {
    if (window.codexLauncher) return;
    const pending = new Map();
    window.codexLauncher = Object.freeze({
        call(route, { session_id }) {
            return new Promise((resolve, reject) => {
                const id = crypto.randomUUID();
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error("Launcher 响应超时"));
                }, 10000);
                pending.set(id, { resolve, reject, timer });
                window.__launcherUsage(JSON.stringify({ id, route, session_id }));
            });
        },
        receive(id, data) {
            const request = pending.get(id);
            if (!request) return;
            clearTimeout(request.timer);
            pending.delete(id);
            if (data.error) request.reject(new Error(data.error));
            else request.resolve(data);
        },
    });
})();
