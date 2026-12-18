/* Playback readiness samples are title-specific and measured on this device. */
const SourceSpeed = (() => {
  const STORE = "kazumi-source-speed-v2", MAX_AGE = 24 * 60 * 60 * 1000;
  function key(bid, plugin, src) { return JSON.stringify([String(bid || ""), plugin, src]); }
  // 只在首次读取时解析 localStorage；之后读内存（排序时会被频繁调用）
  let memo = null;
  function all() {
    if (!memo) { try { memo = JSON.parse(localStorage.getItem(STORE) || "{}") || {}; } catch (_) { memo = {}; } }
    return memo;
  }
  function get(bid, plugin, src) {
    const sample = all()[key(bid, plugin, src)];
    return sample && Date.now() - sample.at < MAX_AGE ? sample : null;
  }
  function save(bid, plugin, src, ms, kind, failed = false, at = Date.now()) {
    if (!bid || !plugin || !src || (!failed && (!Number.isFinite(ms) || ms < 0))) return;
    const samples = all();
    samples[key(bid, plugin, src)] = { ms: failed ? null : ms, kind, failed, at };
    const recent = Object.entries(samples).filter(([, s]) => Date.now() - s.at < MAX_AGE).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
    memo = Object.fromEntries(recent);
    try { localStorage.setItem(STORE, JSON.stringify(memo)); } catch (_) {}
  }
  function score(sample) { return sample && !sample.failed && Number.isFinite(sample.ms) ? sample.ms : Infinity; }
  function label(sample) {
    if (!sample) return "未测速";
    if (sample.failed) return "测速失败";
    return (sample.kind === "playback" ? "实际起播 " : "起播约 ") + (sample.ms / 1000).toFixed(1) + " 秒";
  }
  async function probe({ bid, plugin, src, chooseRoad, signal }) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    if (signal && signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (signal) signal.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, 35000);
    const options = { signal: controller.signal, credentials: "same-origin", cache: "no-store" };
    async function json(url) {
      const response = await fetch(url, options);
      if (!response.ok) { const error = new Error("HTTP " + response.status); error.status = response.status; throw error; }
      return response.json();
    }
    try {
      const data = await json("/api/episodes?" + new URLSearchParams({ plugin, src }));
      const roads = data.roads || [], road = roads[chooseRoad(roads)];
      const episode = road && road.episodes && road.episodes[0];
      if (!episode) throw new Error("没有可测速的剧集");
      // 测速在服务器上进行（视频本来就经服务器代理，差异只在服务器到来源这一段），手机不消耗流量
      const result = await json("/api/probe?" + new URLSearchParams({ plugin, episodeUrl: episode.src }));
      const ms = Number(result.estimateMs);
      if (!Number.isFinite(ms)) throw new Error("测速结果无效");
      save(bid, plugin, src, ms, "probe");
      return ms;
    } catch (error) {
      if ((!signal || !signal.aborted) && error.status !== 503) save(bid, plugin, src, null, "probe", true);
      throw error;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", stop);
    }
  }
  return { get, save, score, label, probe };
})();

/* One discovery run per open title; searches overlap, with two browser-heavy probes. */
const SourceDiscovery = (() => {
  const CACHE = "kazumi-discovery-cache-v4", TTL = 24 * 60 * 60 * 1000;
  let current = null;
  let cacheMemo = null, flushTimer = null;
  function readCache() {
    if (!cacheMemo) { try { cacheMemo = JSON.parse(localStorage.getItem(CACHE) || "{}") || {}; } catch (_) { cacheMemo = {}; } }
    return cacheMemo;
  }
  // 合并写入：一轮检测会完成十几个来源，不必每个都序列化一次整个缓存
  function flushCache() {
    flushTimer = null;
    const data = readCache();
    const recent = Object.entries(data).sort((a, b) => Math.max(...Object.values(b[1]).map(x => x.at)) - Math.max(...Object.values(a[1]).map(x => x.at))).slice(0, 30);
    let encoded = JSON.stringify(Object.fromEntries(recent));
    while (encoded.length > 1000000 && recent.length > 1) { recent.pop(); encoded = JSON.stringify(Object.fromEntries(recent)); }
    cacheMemo = Object.fromEntries(recent);
    try { localStorage.setItem(CACHE, encoded); } catch (_) {}
  }
  if (typeof addEventListener === "function") addEventListener("pagehide", () => { if (flushTimer) { clearTimeout(flushTimer); flushCache(); } });
  function identity(plugin) { return JSON.stringify([plugin.version || "", plugin.baseUrl || ""]); }
  function cached(bid, plugin) {
    const item = (readCache()[String(bid)] || {})[plugin.name];
    return item && item.identity === identity(plugin) && Date.now() - item.at < TTL && (!item.sample || Date.now() - item.sample.at < TTL) ? item : null;
  }
  function remember(bid, plugin, row) {
    const data = readCache(), title = String(bid);
    data[title] = data[title] || {};
    const item = row.items && row.items[0];
    data[title][plugin.name] = { at: Date.now(), identity: identity(plugin), row: { status: row.status, items: row.items, error: row.error }, sample: item ? SourceSpeed.get(bid, plugin.name, item.src) : null };
    for (const id of Object.keys(data)) {
      for (const name of Object.keys(data[id])) if (Date.now() - data[id][name].at >= TTL) delete data[id][name];
      if (!Object.keys(data[id]).length) delete data[id];
    }
    if (!flushTimer) flushTimer = setTimeout(flushCache, 1500);
  }
  function stop() { if (current) current.controller.abort(); }
  function start(bangumi, { search, chooseRoad }) {
    if (current && !current.error && String(current.bid) === String(bangumi.id) && !current.controller.signal.aborted && Date.now() - current.startedAt < TTL) return current;
    stop();
    const controller = new AbortController(), listeners = new Set();
    const job = { bid: bangumi.id, controller, states: {}, plugins: [], complete: false, startedAt: Date.now(), cacheHits: 0 };
    current = job;
    const emit = () => { if (!controller.signal.aborted) for (const listener of listeners) listener(job); };
    job.subscribe = listener => { listeners.add(listener); listener(job); return () => listeners.delete(listener); };
    // Reserve the two real WebView instances; direct API providers do not queue behind them.
    let active = 0; const queue = [];
    const sharedProbes = new Map();
    function acquire() {
      if (controller.signal.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
      if (active < 2) { active++; return Promise.resolve(); }
      return new Promise((resolve, reject) => queue.push({ resolve, reject }));
    }
    function release() { const next = queue.shift(); if (next && !controller.signal.aborted) next.resolve(); else active--; }
    controller.signal.addEventListener("abort", () => {
      for (const task of queue.splice(0)) task.reject(new DOMException("Cancelled", "AbortError"));
      listeners.clear();
    }, { once: true });
    job.ready = (async () => {
      const response = await fetch("/api/plugins", { signal: controller.signal });
      if (!response.ok) { const error = new Error("HTTP " + response.status); error.status = response.status; throw error; }
      job.plugins = await response.json();
      for (const p of job.plugins) job.states[p.name] = { status: "pending", items: null, testing: false };
      emit();
      job.done = Promise.allSettled(job.plugins.map(async p => {
        const row = job.states[p.name];
        const previous = cached(bangumi.id, p);
        if (previous) {
          Object.assign(row, previous.row, { testing: false, queued: false, cached: true });
          if (previous.sample && row.items && row.items[0] && !SourceSpeed.get(bangumi.id, p.name, row.items[0].src)) {
            const x = previous.sample;
            SourceSpeed.save(bangumi.id, p.name, row.items[0].src, x.ms, x.kind, x.failed, x.at);
          }
          job.cacheHits++; emit(); return;
        }
        let transient = false;
        try {
          const items = await search(p.name, bangumi.nameCn || bangumi.name, controller.signal);
          if (controller.signal.aborted) return;
          row.items = items; row.status = items.length ? "success" : "noResult";
          row.testing = !!items.length; row.queued = !!items.length; emit();
          if (!items.length) return;
          const canonical = p.name === "aafun" && job.plugins.some(x => x.name === "moonci") ? "moonci" : p.name;
          const probeKey = JSON.stringify([canonical, items[0].src]);
          if (!sharedProbes.has(probeKey)) sharedProbes.set(probeKey, (async () => {
            const needsSlot = !["giriGiriLove", "sorani"].includes(canonical);
            if (needsSlot) await acquire();
            try {
              if (controller.signal.aborted) throw new DOMException("Cancelled", "AbortError");
              row.queued = false; emit();
              return await SourceSpeed.probe({ bid: bangumi.id, plugin: canonical, src: items[0].src, chooseRoad, signal: controller.signal });
            } finally { if (needsSlot) release(); }
          })());
          const ms = await sharedProbes.get(probeKey);
          if (!controller.signal.aborted && p.name !== canonical) SourceSpeed.save(bangumi.id, p.name, items[0].src, ms, "probe");
        } catch (error) {
          if (!controller.signal.aborted) {
            transient = error.status === 503;
            if (row.items && row.items.length && !transient) SourceSpeed.save(bangumi.id, p.name, row.items[0].src, null, "probe", true);
            if (!row.items) row.status = error.code === "captcha" ? "captcha" : "error";
            row.error = error.message;
          }
        } finally {
          row.testing = false; row.queued = false;
          if (!controller.signal.aborted && !transient) remember(bangumi.id, p, row);
          emit();
        }
      })).then(() => {
        if (flushTimer) { clearTimeout(flushTimer); flushCache(); }
        job.complete = true; emit();
      });
      return job;
    })();
    // A page can disappear while plugin discovery is still loading.
    job.ready.catch(error => { if (!controller.signal.aborted) { job.error = error.message; job.complete = true; emit(); } });
    return job;
  }
  return { start, stop };
})();
