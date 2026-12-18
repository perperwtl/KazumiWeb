// ====== Danmaku ======
class DanmakuLayer {
  constructor(video, container) {
    this.video = video;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "danmaku-canvas";
    container.append(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.items = [];
    this.cursor = 0;
    this.activeRolling = [];
    this.activeFixed = [];
    this.lanes = { rolling: [], top: [], bottom: [] };
    this.lineH = 28;
    this.lastVideoTime = 0;
    this.lastTickAt = 0;
    this.rafId = null;
    this.config = this.loadConfig();
    this.applyVisibility();

    this.resizeObs = new ResizeObserver(() => this.resize());
    this.resizeObs.observe(container);
    this.resize();
    if (this.config.enabled) this.start();
  }

  loadConfig() {
    try {
      const stored = JSON.parse(localStorage.getItem("danmakuConfig") || "{}");
      return {
        enabled: stored.enabled !== false,
        fontSize: stored.fontSize || 22,
        opacity: typeof stored.opacity === "number" ? stored.opacity : 0.8,
        speed: stored.speed || 10,
      };
    } catch (_) {
      return { enabled: true, fontSize: 22, opacity: 0.8, speed: 10 };
    }
  }

  saveConfig() {
    try {
      localStorage.setItem("danmakuConfig", JSON.stringify(this.config));
    } catch (_) {}
  }

  setConfig(patch) {
    Object.assign(this.config, patch);
    this.saveConfig();
    this.applyVisibility();
    this.resize();
    if (this.config.enabled) this.start(); else this.stop();
  }

  applyVisibility() {
    this.canvas.classList.toggle("is-hidden", !this.config.enabled);
  }

  resize() {
    // clientWidth/Height 是布局尺寸，不受全屏旋转（transform）影响
    const r = this.canvas.getBoundingClientRect();
    const rect = { width: this.canvas.clientWidth || r.width, height: this.canvas.clientHeight || r.height };
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cssWidth = rect.width;
    this.cssHeight = rect.height;
    this.dirty = true;
    this.recomputeLanes();
  }

  recomputeLanes() {
    const lineH = this.config.fontSize + 6;
    this.lineH = lineH;
    const maxLanes = Math.max(1, Math.floor(this.cssHeight * 0.75 / lineH));
    const reset = (arr) => {
      const out = new Array(maxLanes).fill(0);
      for (let i = 0; i < Math.min(arr.length, maxLanes); i++) out[i] = arr[i];
      return out;
    };
    this.lanes.rolling = reset(this.lanes.rolling);
    this.lanes.top = reset(this.lanes.top);
    this.lanes.bottom = reset(this.lanes.bottom);
  }

  load(items) {
    this.items = (items || []).slice().sort((a, b) => a.time - b.time);
    this.cursor = 0;
    this.activeRolling = [];
    this.activeFixed = [];
    this.lanes.rolling = this.lanes.rolling.map(() => 0);
    this.lanes.top = this.lanes.top.map(() => 0);
    this.lanes.bottom = this.lanes.bottom.map(() => 0);
  }

  get count() { return this.items.length; }

  start() {
    if (this.rafId != null) return;
    this.dirty = true;
    const tick = (now) => {
      if (!this.lastTickAt) this.lastTickAt = now;
      const dt = Math.min(0.1, (now - this.lastTickAt) / 1000);
      this.lastTickAt = now;
      this.update(dt);
      // 暂停时画面不变，不必每帧重绘
      if (!this.video.paused || this.dirty) { this.render(); this.dirty = false; }
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stop() {
    if (this.rafId != null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
  }

  dispose() {
    this.disposed = true;
    if (this.request) this.request.abort();
    this.stop();
    try { this.resizeObs.disconnect(); } catch (_) {}
    this.canvas.remove();
  }

  update(dt) {
    if (!this.config.enabled || !this.items.length || !this.video) return;
    const now = this.video.currentTime;
    if (Math.abs(now - this.lastVideoTime) > 1) {
      // seek
      let lo = 0, hi = this.items.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.items[mid].time < now) lo = mid + 1; else hi = mid;
      }
      this.cursor = lo;
      this.activeRolling = [];
      this.activeFixed = [];
      this.dirty = true;
      for (const lanes of Object.values(this.lanes)) lanes.fill(0);
    }
    this.lastVideoTime = now;
    if (this.video.paused) return;

    while (this.cursor < this.items.length && this.items[this.cursor].time <= now) {
      this.emit(this.items[this.cursor]);
      this.cursor++;
    }

    for (const d of this.activeRolling) d.x -= d.speed * dt;
    this.activeRolling = this.activeRolling.filter((d) => d.x + d.width > 0);
    this.activeFixed = this.activeFixed.filter((d) => now < d.endTime);
  }

  // 每条弹幕只绘制一次到小画布（描边文字），之后每帧只做位图拷贝：比每帧 shadowBlur 文字快得多
  sprite(text, color) {
    const fs = this.config.fontSize, dpr = Math.min(2, window.devicePixelRatio || 1);
    const font = "600 " + fs + "px -apple-system, \"PingFang SC\", sans-serif";
    const c = document.createElement("canvas"), g = c.getContext("2d");
    g.font = font;
    const w = Math.ceil(g.measureText(text).width) + 6, h = fs + 8;
    c.width = w * dpr; c.height = h * dpr;
    g.scale(dpr, dpr);
    g.font = font; g.textBaseline = "middle"; g.lineJoin = "round";
    g.lineWidth = 3; g.strokeStyle = "rgba(0,0,0,0.75)"; g.strokeText(text, 3, h / 2);
    g.fillStyle = color; g.fillText(text, 3, h / 2);
    return { c, w, h };
  }

  emit(item) {
    const W = this.cssWidth, H = this.cssHeight;
    const color = "#" + (item.color ?? 0xffffff).toString(16).padStart(6, "0");
    const sp = this.sprite(item.message, color);
    const width = sp.w;
    if (item.type === 1) {
      const duration = this.config.speed;
      const speed = (W + width) / duration;
      const now = this.video.currentTime;
      let laneIdx = -1;
      for (let i = 0; i < this.lanes.rolling.length; i++) {
        if (this.lanes.rolling[i] <= now) { laneIdx = i; break; }
      }
      if (laneIdx < 0) return;
      this.lanes.rolling[laneIdx] = now + width / speed + 0.3;
      this.activeRolling.push({ sp, x: W, top: laneIdx * this.lineH + 2, speed, width, color });
    } else if (item.type === 4 || item.type === 5) {
      const top = item.type === 5;
      const lanes = top ? this.lanes.top : this.lanes.bottom;
      const now = this.video.currentTime;
      let laneIdx = -1;
      for (let i = 0; i < lanes.length; i++) {
        if (lanes[i] <= now) { laneIdx = i; break; }
      }
      if (laneIdx < 0) return;
      const duration = 4;
      lanes[laneIdx] = now + duration;
      this.activeFixed.push({
        sp, x: Math.max(4, (W - width) / 2), top: top ? laneIdx * this.lineH + 4 : H - (laneIdx + 1) * this.lineH - 4,
        width, color, endTime: now + duration,
      });
    }
  }

  render() {
    if (!this.config.enabled) return;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);
    ctx.globalAlpha = this.config.opacity;
    for (const d of this.activeRolling) ctx.drawImage(d.sp.c, d.x, d.top, d.sp.w, d.sp.h);
    for (const d of this.activeFixed) ctx.drawImage(d.sp.c, d.x, d.top, d.sp.w, d.sp.h);
  }
}

let activeDanmaku = null;
function disposeDanmaku() {
  if (activeDanmaku) {
    try { activeDanmaku.dispose(); } catch (_) {}
    activeDanmaku = null;
  }
}

// ====== Progress reporting ======
let activeProgressTimer = null;
function disposeProgressReporter() {
  if (activeProgressTimer != null) {
    clearInterval(activeProgressTimer);
    activeProgressTimer = null;
  }
}
async function reportProgress(payload) {
  if (typeof invalidateJsonCache === "function") invalidateJsonCache("/api/history");
  try {
    await fetch("/api/history/progress", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (_) {
    // 进度上报失败不打扰用户
  }
}

// 当前播放页持有的 hls.js 实例，跳出页面时销毁
let activeHls = null;
function disposeHls() {
  if (activeHls) {
    try { activeHls.destroy(); } catch (_) {}
    activeHls = null;
  }
}

// 懒加载 hls.js（只在需要时）
let hlsLoaderPromise = null;
function ensureHlsLoaded() {
  if (typeof Hls !== "undefined") return Promise.resolve();
  if (hlsLoaderPromise) return hlsLoaderPromise;
  hlsLoaderPromise = new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/assets/hls.min.js?v=20261027-v9";
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("hls.js 加载失败"));
    document.head.append(s);
  });
  return hlsLoaderPromise;
}

function nativeHlsSupported(video) {
  return !!(
    video.canPlayType("application/vnd.apple.mpegurl") ||
    video.canPlayType("application/x-mpegURL") ||
    video.canPlayType("audio/mpegurl")
  );
}

async function attachStream(video, data, onError) {
  const streamType = data.streamType || "unknown";
  const looksLikeHls = streamType === "hls" || /\.m3u8/i.test(data.originalUrl || "");

  if (looksLikeHls && !nativeHlsSupported(video)) {
    try {
      await ensureHlsLoaded();
    } catch (e) {
      onError("加载 hls.js 失败：" + e.message);
      return;
    }
    const hls = new Hls({
      enableWorker: true,
      lowLatencyMode: false,
      startFragPrefetch: true,   // 解析 playlist 时就开始拉第一个分片
      maxBufferLength: 60,
      backBufferLength: 90,      // 限制已播放部分的内存占用
    });
    activeHls = hls;
    hls.on(Hls.Events.ERROR, (_, info) => {
      if (info.fatal) {
        switch (info.type) {
          case Hls.ErrorTypes.NETWORK_ERROR:
            hls.startLoad();
            break;
          case Hls.ErrorTypes.MEDIA_ERROR:
            hls.recoverMediaError();
            break;
          default:
            onError("HLS 错误：" + (info.details || info.type));
            disposeHls();
        }
      }
    });
    hls.loadSource(data.playUrl);
    hls.attachMedia(video);
  } else {
    video.src = data.playUrl;
  }
}


// ====== 视频元素资源释放 ======
// iOS Safari 的视频解码管线不随 DOM 移除而释放，且同时存在的管线有
// 硬上限（1~3 个）——不显式释放旧 video，切集后新视频会"一次 206 即死"。
// 标准释放手法：pause → 摘除 src → load()。
let activeVideoEl = null;
function disposeActiveVideo() {
  const v = activeVideoEl;
  activeVideoEl = null;
  if (!v) return;
  try {
    v.pause();
    v.removeAttribute("src");
    while (v.firstChild) v.removeChild(v.firstChild);
    v.load();
  } catch (_) {}
}

// ====== 键盘快捷键（桌面浏览器） ======
// Space/K 播放暂停 · ←/→ ±5s · J/L ±10s · ↑/↓ 音量 · F 全屏 · M 静音 · P 画中画 · S 跳过片头 · N 下一集
let _playerKeyHandler = null;
function disposePlayerKeys() {
  if (_playerKeyHandler) {
    document.removeEventListener("keydown", _playerKeyHandler);
    _playerKeyHandler = null;
  }
}
function bindPlayerKeys(video, actions) {
  disposePlayerKeys();
  const seek = (d) => { video.currentTime = Math.max(0, Math.min((video.duration || Infinity) - 0.5, video.currentTime + d)); };
  _playerKeyHandler = (ev) => {
    const tag = (ev.target && ev.target.tagName) || "";
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || ev.metaKey || ev.ctrlKey || ev.altKey) return;
    if (document.querySelector(".sheet-mask")) return;
    const k = ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
    const map = {
      " ": () => (video.paused ? video.play() : video.pause()),
      k: () => (video.paused ? video.play() : video.pause()),
      ArrowLeft: () => seek(-5), ArrowRight: () => seek(5),
      j: () => seek(-10), l: () => seek(10),
      ArrowUp: () => { video.volume = Math.min(1, video.volume + 0.1); },
      ArrowDown: () => { video.volume = Math.max(0, video.volume - 0.1); },
      f: () => actions.toggleFullscreen && actions.toggleFullscreen(),
      m: () => { video.muted = !video.muted; },
      p: () => togglePictureInPicture(video),
      s: () => actions.skipIntro && actions.skipIntro(),
      n: () => actions.next && actions.next(),
    };
    if (!map[k]) return;
    ev.preventDefault();
    map[k]();
  };
  document.addEventListener("keydown", _playerKeyHandler);
}

// ====== 画中画 ======
// 标准 API（Chrome/Edge）与 WebKit presentation mode（iOS/macOS Safari）
function pipSupported(video) {
  return (
    (document.pictureInPictureEnabled && !video.disablePictureInPicture) ||
    typeof video.webkitSetPresentationMode === "function"
  );
}
async function togglePictureInPicture(video) {
  try {
    if (typeof video.webkitSetPresentationMode === "function" &&
        !document.pictureInPictureEnabled) {
      const mode = video.webkitPresentationMode;
      video.webkitSetPresentationMode(mode === "picture-in-picture" ? "inline" : "picture-in-picture");
      return;
    }
    if (document.pictureInPictureElement === video) await document.exitPictureInPicture();
    else await video.requestPictureInPicture();
  } catch (_) {
    // 部分浏览器要求用户手势内调用；静默失败即可
  }
}

// ============================================================
// 播放页：视频（叠加层：加载 / 出错 / 下一集倒计时）+ 控件条 + 选集 / 评论 / 弹幕
// 不恢复上次的播放时间点：每一集都从头开始。
// ============================================================
// 预解析结果（下一集提前解析，切集即播）。代理会话 2 小时有效，这里只用 10 分钟内的结果。
const RESOLVE_CACHE = new Map();
const RESOLVE_TTL = 10 * 60 * 1000;
function resolveUrl(plugin, episodeUrl) {
  return "/api/resolve?plugin=" + encodeURIComponent(plugin) + "&episodeUrl=" + encodeURIComponent(episodeUrl);
}
function cachedResolve(plugin, episodeUrl) {
  const hit = RESOLVE_CACHE.get(plugin + "\n" + episodeUrl);
  return hit && Date.now() - hit.at < RESOLVE_TTL ? hit.data : null;
}
function prefetchResolve(plugin, episodeUrl) {
  const key = plugin + "\n" + episodeUrl;
  if (cachedResolve(plugin, episodeUrl) || RESOLVE_CACHE.has(key + "\npending")) return;
  RESOLVE_CACHE.set(key + "\npending", true);
  fetchJsonOnce(resolveUrl(plugin, episodeUrl))
    .then((data) => RESOLVE_CACHE.set(key, { at: Date.now(), data }))
    .catch(() => {})
    .finally(() => RESOLVE_CACHE.delete(key + "\npending"));
}
function loadPlayerPrefs() {
  try { return JSON.parse(localStorage.getItem("playerPrefs") || "{}") || {}; } catch (_) { return {}; }
}
function savePlayerPrefs(patch) {
  try { localStorage.setItem("playerPrefs", JSON.stringify(Object.assign(loadPlayerPrefs(), patch))); } catch (_) {}
}
// 工具格子：图标在上、文字在下，自动换行排列（不需要横向滑动）
function toolTile(icon, label, onclick, cls) {
  const b = el("button", { class: "tool-tile" + (cls ? " " + cls : ""), type: "button", title: label });
  b.append(iconNode(icon), el("span", { class: "label" }, label));
  if (onclick) b.addEventListener("click", onclick);
  return b;
}
// 下拉格子：透明的原生 <select> 盖在格子上，iPhone 上弹出系统选择器
function selectTile(icon, ariaLabel, options, value, onChange) {
  const select = el("select", { "aria-label": ariaLabel });
  for (const o of options) {
    const opt = el("option", { value: String(o.value) }, o.label);
    if (o.value === value) opt.setAttribute("selected", "");
    select.append(opt);
  }
  const text = el("span", { class: "label" });
  const sync = () => { text.textContent = (options.find((o) => String(o.value) === select.value) || options[0]).label; };
  select.addEventListener("change", () => { sync(); onChange(select.value); });
  sync();
  return el("label", { class: "tool-tile has-select", title: ariaLabel }, iconNode(icon), text, select);
}
function pillButton(icon, label, onclick, cls) {
  const b = el("button", { class: "pill-btn" + (cls ? " " + cls : ""), type: "button", "aria-label": label, title: label });
  b.append(iconNode(icon), el("span", { class: "label" }, label));
  if (onclick) b.addEventListener("click", onclick);
  return b;
}

async function renderPlayer(params) {
  disposeActiveVideo();
  disposeHls();
  disposeDanmaku();
  disposeProgressReporter();
  disposePlayerKeys();
  const { plugin, episodeUrl, title, bid, episode, road, src } = params;
  const epNum = parseInt(episode || "1", 10);
  const roadNum = parseInt(road || "0", 10);
  const seriesTitle = (title || "").split(" · ").slice(0, -1).join(" · ") || title || "";
  const epName = (title || "").split(" · ").pop() || "";
  $app.innerHTML = "";
  renderNavRail("");
  window.scrollTo(0, 0);
  document.title = (seriesTitle ? seriesTitle + " " : "") + episodeTitleShort(epName, epNum - 1) + " · Kazumi";

  const page = el("div", { class: "page player-page" });
  const bar = appBar({ title: seriesTitle || "播放", back: true, compact: true, actions: [
    bid ? iconBtn("info_outline", { label: "番剧详情", onclick: () => go("/bangumi", { id: bid }) }) : null,
  ] });
  $app.append(bar, page);

  // ---- 视频区 ----
  const video = el("video", { controls: true, playsinline: true, "webkit-playsinline": true, preload: "auto", "x-webkit-airplay": "allow" });
  const overlay = el("div", { class: "player-overlay" });
  const overlayText = el("div", { class: "overlay-text" }, "正在解析视频源…");
  const overlaySub = el("div", { class: "overlay-sub" }, plugin || "");
  overlay.append(el("div", { class: "loader" }), overlayText, overlaySub);
  const playerWrap = el("div", { class: "player-wrap" }, video, overlay);
  const main = el("div", { class: "player-main" }, playerWrap);
  const panel = el("div", { class: "player-panel" });
  page.append(el("div", { class: "player-layout" }, main, panel));
  activeVideoEl = video;

  const epHeading = el("div", { class: "player-heading" },
    el("h1", { class: "player-title" }, seriesTitle || title || ""),
    el("div", { class: "player-ep" }, episodeTitleShort(epName, epNum - 1), el("span", { class: "quality-badge is-empty" })));
  const statusLine = el("div", { class: "player-status", role: "status" }, plugin + " · 正在连接…");
  main.append(epHeading);

  function showOverlay(text, sub, opts) {
    overlay.innerHTML = "";
    overlay.className = "player-overlay" + (opts && opts.error ? " is-error" : "");
    if (!(opts && opts.error)) overlay.append(el("div", { class: "loader" }));
    else overlay.append(el("span", { class: "overlay-icon", html: ICONS.error_outline }));
    overlay.append(el("div", { class: "overlay-text" }, text));
    if (sub) overlay.append(el("div", { class: "overlay-sub" }, sub));
    if (opts && opts.actions) overlay.append(el("div", { class: "overlay-actions" }, ...opts.actions));
  }
  const hideOverlay = () => { overlay.className = "player-overlay is-hidden"; };
  const errorActions = () => [
    button("重试", { variant: "filled", small: true, icon: "refresh", onclick: () => renderPlayer({ ...params, fresh: "1" }) }),
    bid ? button("换个来源", { variant: "tonal", small: true, onclick: () => go("/bangumi", { id: bid }) }) : null,
  ].filter(Boolean);

  // ---- 解析（优先用预解析结果）----
  const resolveStarted = performance.now();
  const tick = setInterval(() => {
    overlayText.textContent = "正在解析视频源… " + ((performance.now() - resolveStarted) / 1000).toFixed(0) + " 秒";
  }, 1000);
  let data = params.fresh ? null : cachedResolve(plugin, episodeUrl);
  const fromCache = !!data;
  if (!data) {
    try {
      data = await fetchJson(resolveUrl(plugin, episodeUrl));
    } catch (e) {
      clearInterval(tick);
      if (!page.isConnected) return;
      SourceSpeed.save(bid, plugin, src, null, "playback", true);
      statusLine.textContent = plugin + " · 解析失败";
      showOverlay("解析失败", e.message, { error: true, actions: errorActions() });
      main.append(statusLine);
      return;
    }
  }
  clearInterval(tick);
  if (!page.isConnected) return;
  RESOLVE_CACHE.set(plugin + "\n" + episodeUrl, { at: Date.now(), data });
  const resolvedMs = fromCache ? 0 : performance.now() - resolveStarted;
  const routeNote = data.routeFallback ? " · 已切换可用线路" : "";
  const streamLabel = data.streamType === "hls" ? "HLS" : data.streamType === "mp4" ? "MP4" : "直链";
  const baseStatus = data.pluginName + " · " + streamLabel + (fromCache ? " · 已预解析" : " · 解析 " + (resolvedMs / 1000).toFixed(1) + "s") + routeNote;
  statusLine.textContent = baseStatus;
  overlayText.textContent = "正在缓冲…";

  // 起播耗时记录（用于来源测速排序；不计算按下播放前的等待）
  const mediaStarted = performance.now();
  let speedRecorded = false;
  const recordSpeed = (bufferMs) => {
    if (speedRecorded) return;
    speedRecorded = true;
    SourceSpeed.save(bid, plugin, src, (Number(params.preparationMs) || 0) + resolvedMs + bufferMs, "playback");
  };
  let playRequestedAt = null;
  video.addEventListener("loadeddata", () => {
    if (playRequestedAt === null) recordSpeed(performance.now() - mediaStarted);
    hideOverlay();
  }, { once: true });
  video.addEventListener("canplay", hideOverlay, { once: true });
  video.addEventListener("play", () => { if (playRequestedAt === null) playRequestedAt = performance.now(); }, { once: true });
  video.addEventListener("playing", () => {
    hideOverlay();
    const ms = performance.now() - (playRequestedAt || mediaStarted);
    recordSpeed(ms);
    statusLine.textContent = baseStatus + " · 起播 " + (ms / 1000).toFixed(1) + "s";
  }, { once: true });
  video.addEventListener("waiting", () => { if (video.currentTime > 0.5 && overlay.classList.contains("is-hidden")) playerWrap.classList.add("is-buffering"); });
  video.addEventListener("playing", () => playerWrap.classList.remove("is-buffering"));
  video.addEventListener("error", () => {
    // 预解析的地址可能已过期：自动重新解析一次
    if (fromCache) { RESOLVE_CACHE.delete(plugin + "\n" + episodeUrl); renderPlayer({ ...params, fresh: "1" }); return; }
    SourceSpeed.save(bid, plugin, src, null, "playback", true);
    statusLine.textContent = baseStatus + " · 视频加载失败";
    showOverlay("视频加载失败", "来源可能已失效，或浏览器不支持该格式", { error: true, actions: errorActions() });
  });

  const prefs = loadPlayerPrefs();
  const RATES = [0.75, 1.0, 1.25, 1.5, 2.0];
  const initialRate = RATES.includes(prefs.rate) ? prefs.rate : 1.0;
  video.addEventListener("loadedmetadata", () => { video.playbackRate = initialRate; }, { once: true });
  // 分辨率：自适应码流切换清晰度时 video 会触发 resize
  const showQuality = () => {
    const label = qualityLabel(video.videoWidth, video.videoHeight);
    if (!label) return;
    const badge = epHeading.querySelector(".quality-badge");
    badge.textContent = label;
    badge.title = video.videoWidth + "×" + video.videoHeight;
    badge.className = "quality-badge q-" + label.toLowerCase();
    rememberSourceQuality(plugin, label);
  };
  video.addEventListener("loadedmetadata", showQuality);
  video.addEventListener("resize", showQuality);
  video.style.objectFit = ["contain", "cover", "fill"].includes(prefs.fit) ? prefs.fit : "contain";

  await attachStream(video, data, (msg) => showOverlay("播放出错", msg, { error: true, actions: errorActions() }));
  if (!page.isConnected) return;
  // 尝试自动播放（浏览器不允许时保留播放按钮，用户点一下即可）
  const p = video.play();
  if (p && p.catch) p.catch(() => { if (video.readyState >= 2) hideOverlay(); });

  // ---- 控件条 ----
  const prevBtn = pillButton("skip_previous", "上一集");
  const nextBtn = pillButton("skip_next", "下一集");
  prevBtn.disabled = nextBtn.disabled = true;
  const skipBtn = pillButton("fast_forward", "跳过片头", () => {
    video.currentTime = Math.min((video.duration || Infinity) - 1, video.currentTime + 85);
    toast("已快进 85 秒");
  });
  const rateTile = selectTile("speed", "倍速", RATES.map((r) => ({ value: r, label: r === 1 ? "1.0x" : r + "x" })), initialRate, (v) => {
    const r = parseFloat(v);
    if (!Number.isNaN(r)) { video.playbackRate = r; savePlayerPrefs({ rate: r }); }
  });
  const fitTile = selectTile("aspect_ratio", "画面比例", [{ value: "contain", label: "画面适应" }, { value: "cover", label: "画面填充" }, { value: "fill", label: "画面拉伸" }],
    video.style.objectFit, (v) => { video.style.objectFit = v; savePlayerPrefs({ fit: v }); });
  // 自动连播默认关闭，可在这里打开（记住选择）
  let autoNext = prefs.autoNext === true;
  const autoBtn = toolTile("autoplay", "自动连播", () => {
    autoNext = !autoNext;
    savePlayerPrefs({ autoNext });
    autoBtn.classList.toggle("is-on", autoNext);
    toast(autoNext ? "已开启自动连播" : "已关闭自动连播");
  }, autoNext ? "is-on" : "");
  const expandBtn = toolTile("fullscreen", "全屏", () => expand(true));
  const reloadBtn = toolTile("refresh", "重新解析", () => renderPlayer({ ...params, fresh: "1" }));
  const tools = el("div", { class: "player-tools" });
  main.append(el("div", { class: "player-nav" }, prevBtn, nextBtn, skipBtn), tools, statusLine);

  // ---- 选集（只拉一次：上一集/下一集、自动连播、选集面板共用）----
  const playCtx = { plugin, src, title: seriesTitle, bid };
  const roadsPromise = plugin && src ? loadRoadsAndHistory(plugin, src, bid).catch(() => null) : Promise.resolve(null);
  let nextParams = null;
  const goNext = () => { if (nextParams) go("/play", nextParams); };
  roadsPromise.then((info) => {
    const currentRoad = info && info.roads[roadNum];
    if (!currentRoad || !Array.isArray(currentRoad.episodes) || !page.isConnected) return;
    const eps = currentRoad.episodes;
    const idx = epNum - 1;
    if (idx > 0) {
      prevBtn.disabled = false;
      prevBtn.addEventListener("click", () => go("/play", playEpisodeParams(playCtx, eps[idx - 1], idx - 1, roadNum)));
    }
    if (idx < eps.length - 1) {
      nextParams = playEpisodeParams(playCtx, eps[idx + 1], idx + 1, roadNum);
      nextBtn.disabled = false;
      nextBtn.addEventListener("click", goNext);
    }
    setupMediaSession();
  });

  // 看到 75%（或最后 3 分钟）时预解析下一集
  let prefetched = false;
  video.addEventListener("timeupdate", () => {
    if (prefetched || !nextParams || !video.duration) return;
    if (video.currentTime / video.duration > 0.75 || video.duration - video.currentTime < 180) {
      prefetched = true;
      prefetchResolve(plugin, nextParams.episodeUrl);
    }
  });
  // 播完自动连播：5 秒倒计时，可取消
  video.addEventListener("ended", () => {
    if (!autoNext || !nextParams || !page.isConnected) return;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    let left = 5;
    const count = el("div", { class: "overlay-text" }, left + " 秒后播放下一集");
    const timer = setInterval(() => {
      left--;
      count.textContent = left + " 秒后播放下一集";
      if (left <= 0) { clearInterval(timer); goNext(); }
    }, 1000);
    overlay.innerHTML = "";
    overlay.className = "player-overlay is-next";
    overlay.append(count, el("div", { class: "overlay-sub" }, nextParams.title.split(" · ").pop()),
      el("div", { class: "overlay-actions" },
        button("立即播放", { variant: "filled", small: true, icon: "skip_next", onclick: () => { clearInterval(timer); goNext(); } }),
        button("取消", { variant: "tonal", small: true, onclick: () => { clearInterval(timer); hideOverlay(); } })));
    const stop = () => clearInterval(timer);
    window.addEventListener("hashchange", stop, { once: true });
  });

  bindPlayerKeys(video, { skipIntro: () => skipBtn.click(), next: goNext, toggleFullscreen: () => expand(!isFullscreen()) });

  // 系统媒体控制（iPhone 锁屏 / 控制中心、耳机按键）
  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const ms = navigator.mediaSession;
    const meta = { title: episodeTitleShort(epName, epNum - 1), artist: seriesTitle, album: "Kazumi" };
    const apply = (artwork) => { try { ms.metadata = new MediaMetadata(artwork ? { ...meta, artwork } : meta); } catch (_) {} };
    apply(null);
    if (bid) fetchJson("/api/bangumi/" + bid).then((b) => {
      const img = bestBangumiImage(b.images);
      if (img && page.isConnected) apply([{ src: bangumiImageUrl(img, 320), sizes: "512x512", type: "image/webp" }]);
    }).catch(() => {});
    const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch (_) {} };
    set("previoustrack", prevBtn.disabled ? null : () => prevBtn.click());
    set("nexttrack", nextParams ? goNext : null);
    set("seekbackward", (d) => { video.currentTime = Math.max(0, video.currentTime - ((d && d.seekOffset) || 10)); });
    set("seekforward", (d) => { video.currentTime = video.currentTime + ((d && d.seekOffset) || 10); });
  }

  // ====== 弹幕 ======
  const danmaku = new DanmakuLayer(video, playerWrap);
  activeDanmaku = danmaku;

  let danmakuLoaded = false;
  let danmakuLoading = false;
  let selectedDanmaku = null;
  let loadVersion = 0;
  const dmToggle = toolTile("subtitles", "弹幕", () => setDanmakuEnabled(!danmaku.config.enabled));
  dmToggle.classList.add("danmaku-toggle");
  const dmStatus = el("span", { class: "danmaku-status", role: "status", "aria-live": "polite" });
  // 网页全屏：视频 + 弹幕同一层（iPhone 原生全屏只能显示视频）
  const expandedToggle = button("", { variant: "tonal", small: true, onclick: () => setDanmakuEnabled(!danmaku.config.enabled) });
  expandedToggle.classList.add("danmaku-expanded-toggle");
  // 全屏（弹幕一起显示）：电脑 / iPad 用元素全屏；iPhone 不支持元素全屏，用网页全屏，
  // 竖着拿手机时把画面旋转成横屏铺满。
  const canElementFullscreen = !!(document.fullscreenEnabled && playerWrap.requestFullscreen);
  const syncRotation = () => {
    playerWrap.classList.toggle("is-rotated", playerWrap.classList.contains("web-fullscreen") && innerHeight > innerWidth);
    danmaku.resize();
  };
  const setWebFullscreen = (enabled) => {
    playerWrap.classList.toggle("web-fullscreen", enabled);
    document.body.classList.toggle("has-web-fullscreen", enabled);
    syncRotation();
  };
  const expand = (enabled) => {
    if (canElementFullscreen) {
      if (enabled && document.fullscreenElement !== playerWrap) playerWrap.requestFullscreen().catch(() => setWebFullscreen(true));
      if (!enabled) {
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        setWebFullscreen(false);
      }
      return;
    }
    setWebFullscreen(enabled);
  };
  const isFullscreen = () => document.fullscreenElement === playerWrap || playerWrap.classList.contains("web-fullscreen");
  addEventListener("resize", syncRotation);
  // 视频自带的全屏按钮只能显示视频本身：弹幕开着时改用上面的全屏
  const onFullscreenChange = () => {
    if (document.fullscreenElement === video && danmaku.config.enabled && canElementFullscreen) {
      document.exitFullscreen().then(() => playerWrap.requestFullscreen()).catch(() => {});
    }
    danmaku.resize();
  };
  document.addEventListener("fullscreenchange", onFullscreenChange);
  video.addEventListener("webkitbeginfullscreen", () => {
    if (canElementFullscreen || !danmaku.config.enabled) return;
    const wasPlaying = !video.paused;
    setTimeout(() => {
      try { video.webkitExitFullscreen(); } catch (_) {}
      setWebFullscreen(true);
      if (wasPlaying) video.play().catch(() => {});
    }, 250);
  });
  window.addEventListener("hashchange", () => {
    removeEventListener("resize", syncRotation);
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, { once: true });
  const closeExpand = button("退出全屏", { variant: "tonal", small: true, onclick: () => expand(false) });
  playerWrap.append(el("div", { class: "web-fullscreen-controls" }, expandedToggle, closeExpand));
  tools.append(dmToggle, rateTile, autoBtn, expandBtn);
  if (pipSupported(video)) tools.append(toolTile("picture_in_picture", "画中画", () => togglePictureInPicture(video)));
  tools.append(fitTile, reloadBtn);
  statusLine.after(dmStatus);
  function syncDanmakuToggle() {
    const on = danmaku.config.enabled;
    dmToggle.querySelector(".label").textContent = on ? "弹幕开" : "弹幕关";
    dmToggle.classList.toggle("is-on", on);
    dmToggle.setAttribute("aria-pressed", String(on));
    expandedToggle.textContent = on ? "弹幕：开" : "弹幕：关";
    expandedToggle.setAttribute("aria-pressed", String(on));
    enableTile.querySelector('[role="switch"]').setAttribute("aria-checked", String(on));
  }
  function danmakuStatus(text) {
    danmakuDesc.textContent = text;
    dmStatus.textContent = danmaku.config.enabled ? text : "";
  }
  function setDanmakuEnabled(enabled) {
    danmaku.setConfig({ enabled });
    syncDanmakuToggle();
    if (!enabled) {
      if (danmaku.request) danmaku.request.abort();
      loadVersion++;
      danmakuLoading = false;
      dmStatus.textContent = "";
    } else if (danmakuLoaded) {
      dmStatus.textContent = "本集 " + danmaku.count + " 条弹幕";
    } else { loadEpisodeDanmaku(); }
  }
  async function loadEpisodeDanmaku() {
    if (danmaku.disposed || danmakuLoading || !danmaku.config.enabled) return;
    if (!selectedDanmaku && !bid) {
      danmakuStatus("请在弹幕设置中选择番剧和分集");
      return;
    }
    const version = ++loadVersion;
    danmakuLoading = true;
    danmaku.request = new AbortController();
    const controller = danmaku.request;
    const deadline = setTimeout(() => controller.abort(), 30000);
    danmakuStatus("正在加载弹幕…");
    try {
      const dm = selectedDanmaku
        ? await fetchJsonOnce("/api/danmaku/episode?episodeId=" + encodeURIComponent(selectedDanmaku.episodeId), { signal: controller.signal })
        : await autoMatchDanmaku(bid, epName, epNum, controller.signal);
      if (danmaku.disposed || version !== loadVersion || !danmaku.config.enabled) return;
      danmaku.load(dm.items || []);
      danmakuLoaded = true;
      danmakuStatus("本集 " + danmaku.count + " 条弹幕");
      const picked = selectedDanmaku || dm;
      sourceTile.querySelector(".tile-desc").textContent = (picked.animeTitle || "自动匹配") + " · " + (picked.episodeTitle || ("第 " + epNum + " 集"));
      if (!danmaku.count) danmakuStatus("本集暂无弹幕，可在「弹幕」面板手动选择");
    } catch (error) {
      if (danmaku.disposed || version !== loadVersion || !danmaku.config.enabled) return;
      danmakuStatus(error.name === "AbortError" ? "弹幕加载超时，关闭再开启可重试"
        : error.status === 404 ? "弹弹play 上没有找到这一集的弹幕，可在「弹幕设置」里手动选择" : "弹幕暂不可用，可在「弹幕设置」里手动选择");
    } finally {
      clearTimeout(deadline);
      if (version === loadVersion) danmakuLoading = false;
    }
  }
  const sourceTile = tile({ icon: "unfold_more", title: "弹幕源", desc: "自动匹配本集 · 弹弹play", chevron: true, onclick: () => {
    openDanmakuSourceSheet({ keyword: seriesTitle, onPick: (pick) => {
      if (danmaku.disposed) return;
      // 记住这部番手动选的弹幕源，之后每一集自动沿用
      if (bid && pick.animeId) saveDanmakuChoice(bid, { animeId: pick.animeId, animeTitle: pick.animeTitle, manual: true });
      if (danmaku.request) danmaku.request.abort();
      loadVersion++;
      danmakuLoading = false;
      danmakuLoaded = false;
      danmaku.load([]);
      selectedDanmaku = pick;
      setDanmakuEnabled(true);
    } });
  } });
  const enableTile = switchTile({ icon: "subtitles", title: "显示弹幕", checked: danmaku.config.enabled, onChange: setDanmakuEnabled });
  const danmakuSection = section({
    title: "弹幕",
    desc: "加载中…",
    rows: [
      splitRow(sourceTile),
      splitRow(enableTile),
      splitRow(sliderTile({ label: "字号", min: 14, max: 36, step: 1, value: danmaku.config.fontSize,
        format: (v) => v + " px", onInput: (v) => danmaku.setConfig({ fontSize: v }) })),
      splitRow(sliderTile({ label: "不透明度", min: 20, max: 100, step: 5, value: Math.round(danmaku.config.opacity * 100),
        format: (v) => v + "%", onInput: (v) => danmaku.setConfig({ opacity: v / 100 }) })),
      splitRow(sliderTile({ label: "滚动时长", min: 5, max: 20, step: 1, value: danmaku.config.speed,
        format: (v) => v + " 秒", onInput: (v) => danmaku.setConfig({ speed: v }) })),
    ],
  });
  const danmakuDesc = danmakuSection.querySelector(".section-desc");
  syncDanmakuToggle();
  if (danmaku.config.enabled) loadEpisodeDanmaku();
  else danmakuStatus("弹幕已关闭");

  // ====== 面板：选集 | 评论 | 弹幕 ======
  const panelTabs = el("div", { class: "tabs no-divider", role: "tablist" });
  const panelBody = el("div", { class: "player-panel-body" });
  panel.append(panelTabs, panelBody);
  let panelTab = "episodes";
  const panelNodes = {};
  async function renderPanel() {
    panelBody.innerHTML = "";
    for (const k of Object.keys(panelNodes)) panelNodes[k].classList.toggle("is-active", k === panelTab);
    if (panelTab === "danmaku") { panelBody.append(danmakuSection); return; }
    if (panelTab === "comments") { panelBody.append(episodeCommentsPanel(bid, epNum)); return; }
    panelBody.append(loadingNode("", "medium"));
    const info = await roadsPromise;
    if (panelTab !== "episodes") return;
    panelBody.innerHTML = "";
    if (!info || !info.roads.length) { panelBody.append(emptyState({ icon: "live_tv", title: "没有可用的播放列表", compact: true })); return; }
    panelBody.append(episodePanel({
      plugin, src, title: seriesTitle, bid, roads: info.roads, lastWatched: info.lastWatched,
      activeRoadIdx: roadNum, currentRoad: roadNum, currentEpisode: epNum,
    }));
  }
  for (const t of [{ key: "episodes", label: "选集" }, { key: "comments", label: "评论" }, { key: "danmaku", label: "弹幕设置" }]) {
    const node = el("button", { class: "tab sl" + (t.key === panelTab ? " is-active" : ""), type: "button", role: "tab" }, t.label);
    node.addEventListener("click", () => { panelTab = t.key; renderPanel(); });
    panelNodes[t.key] = node;
    panelTabs.append(node);
  }
  renderPanel();

  // ====== 观看进度上报（供历史 / 继续观看使用；不会用于跳转时间点）======
  if (bid && episode && plugin) {
    // 离开页面时 video 已被释放（currentTime 归零），所以记住最后的播放位置
    let lastT = 0;
    video.addEventListener("timeupdate", () => { if (video.currentTime > 0) lastT = video.currentTime; });
    const send = () => {
      const t = lastT;
      if (t < 5) return;
      reportProgress({
        bangumiId: parseInt(bid, 10),
        pluginName: plugin,
        episode: epNum,
        road: roadNum,
        progressMs: Math.floor(t * 1000),
        // KazumiWeb 契约：lastSrc = 本集地址，src = 详情页地址（恢复上一集/下一集）
        lastSrc: episodeUrl,
        episodeName: epName,
        deviceId: getDeviceId(),
        src: src || "",
      });
    };
    activeProgressTimer = setInterval(() => { if (!video.paused) send(); }, 10000);
    video.addEventListener("pause", send);
    video.addEventListener("ended", send);
    const onHide = () => { if (document.visibilityState === "hidden") send(); };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("hashchange", () => { send(); document.removeEventListener("visibilitychange", onHide); }, { once: true });
    window.addEventListener("pagehide", send, { once: true });
  }
}

// 离开播放页时销毁 hls.js + 弹幕 + 进度上报
window.addEventListener("hashchange", () => {
  const { path } = parseRoute();
  if (path !== "/play") {
    disposeHls();
    disposeDanmaku();
    disposeProgressReporter();
    document.body.classList.remove("has-web-fullscreen");
    document.title = "Kazumi";
    if ("mediaSession" in navigator) try { navigator.mediaSession.metadata = null; } catch (_) {}
  }
});

// ============================================================
// 弹幕源切换（danmaku_source_sheet.dart）：选择弹幕源 → 选择番剧 → 选择分集
// ============================================================
// ====== 弹幕自动匹配 ======
// 1) 这部番手动选过的弹幕源；2) 弹弹play 的 Bangumi ID 映射（服务器）；3) 按名称检索弹弹play，
// 用和视频来源相同的「标题 + 季数」规则挑选。集数先用来源自己的集号（如 第05集），再用列表位置。
function danmakuChoices() { try { return JSON.parse(localStorage.getItem("kazumi-danmaku-choice") || "{}") || {}; } catch (_) { return {}; } }
function saveDanmakuChoice(bid, choice) {
  const all = danmakuChoices();
  all[bid] = { ...choice, at: Date.now() };
  const recent = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, 200);
  try { localStorage.setItem("kazumi-danmaku-choice", JSON.stringify(Object.fromEntries(recent))); } catch (_) {}
}
async function danmakuFromAnime(anime, numbers, signal) {
  const eps = (await fetchJsonOnce("/api/danmaku/episodes?animeId=" + encodeURIComponent(anime.animeId), { signal })).items || [];
  const ep = numbers.map((n) => eps.find((e) => String(e.episodeNumber) === String(n))).find(Boolean);
  if (!ep) return null;
  const dm = await fetchJsonOnce("/api/danmaku/episode?episodeId=" + encodeURIComponent(ep.episodeId), { signal });
  return { ...dm, animeTitle: anime.animeTitle, episodeTitle: ep.episodeTitle };
}
async function autoMatchDanmaku(bid, epName, position, signal) {
  const label = episodeLabel(epName, position - 1);
  const numbers = [...new Set([!label.long && /^\d+$/.test(label.short) ? Number(label.short) : position, position])];
  const remembered = danmakuChoices()[bid];
  if (remembered && remembered.manual) {
    const dm = await danmakuFromAnime(remembered, numbers, signal);
    if (dm) return dm;
  }
  try {
    return await fetchJsonOnce("/api/danmaku?bangumiId=" + encodeURIComponent(bid) + "&episode=" + numbers[0] + "&alt=" + position, { signal });
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  let anime = remembered;
  if (!anime) {
    const b = await fetchJson("/api/bangumi/" + bid);
    const targets = [b.nameCn, b.name, ...(b.alias || [])].filter(Boolean);
    for (const kw of searchKeywords(b)) {
      const found = (await fetchJsonOnce("/api/danmaku/search?keyword=" + encodeURIComponent(kw), { signal })).items || [];
      for (const a of found) {
        const tier = matchTier(targets, a.animeTitle);
        if (tier >= 0 && (!anime || tier < anime.tier)) anime = { animeId: a.animeId, animeTitle: a.animeTitle, tier };
      }
      if (anime && anime.tier === 0) break;
    }
    if (!anime) { const e = new Error("未找到对应弹幕"); e.status = 404; throw e; }
    saveDanmakuChoice(bid, { animeId: anime.animeId, animeTitle: anime.animeTitle });
  }
  const dm = await danmakuFromAnime(anime, numbers, signal);
  if (!dm) { const e = new Error("本集暂未匹配到弹幕"); e.status = 404; throw e; }
  return dm;
}

function danmakuSearchHistory() {
  try { const a = JSON.parse(localStorage.getItem("danmakuSearchHistory") || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}
function pushDanmakuSearchHistory(kw) {
  const arr = danmakuSearchHistory().filter((x) => x !== kw);
  arr.unshift(kw);
  try { localStorage.setItem("danmakuSearchHistory", JSON.stringify(arr.slice(0, 5))); } catch (_) {}
}
// opts: { keyword, onPick({ episodeId, animeTitle, episodeTitle }) }
function openDanmakuSourceSheet(opts) {
  let step = 0;           // 0 搜索 1 番剧 2 分集
  let keyword = opts.keyword || "";
  let animes = [];
  let anime = null;
  let episodes = [];
  openSheet({ title: "选择弹幕源", compact: true }, (body, close, ctl) => {
    const backBtn = iconBtn("arrow_back", { label: "返回" });
    backBtn.style.display = "none";
    ctl.sheet.querySelector(".sheet-header").prepend(backBtn);
    backBtn.addEventListener("click", () => { step = Math.max(0, step - 1); render(); });
    const progress = el("div", { class: "step-bar" }, el("span", {}), el("span", {}), el("span", {}));
    const content = el("div", {});
    body.append(progress, content);

    function setHeader() {
      ctl.setTitle(["选择弹幕源", "选择番剧", "选择分集"][step]);
      ctl.setDesc(step === 0 ? "" : step === 1 ? keyword : (anime ? anime.animeTitle : ""));
      backBtn.style.display = step > 0 ? "" : "none";
      [...progress.children].forEach((seg, i) => {
        seg.className = i < step ? "is-done" : i === step ? "is-current" : "";
      });
    }
    async function doSearch(kw) {
      keyword = kw;
      pushDanmakuSearchHistory(kw);
      step = 1;
      render();
      content.innerHTML = "";
      content.append(loadingNode("正在检索弹幕源", "medium"));
      try {
        const data = await fetchJson("/api/danmaku/search?keyword=" + encodeURIComponent(kw));
        animes = data.items || [];
      } catch (e) {
        content.innerHTML = "";
        content.append(errorState({ title: "弹幕源检索失败", message: e.message, compact: true, onRetry: () => doSearch(kw),
          actions: [button("返回搜索", { onclick: () => { step = 0; render(); } })] }));
        return;
      }
      if (step === 1) render();
    }
    async function pickAnime(a) {
      anime = a;
      step = 2;
      render();
      content.innerHTML = "";
      content.append(loadingNode("正在获取分集", "medium"));
      try {
        const data = await fetchJson("/api/danmaku/episodes?animeId=" + encodeURIComponent(a.animeId));
        episodes = data.items || [];
      } catch (e) {
        content.innerHTML = "";
        content.append(errorState({ title: "获取分集失败", message: e.message, compact: true, onRetry: () => pickAnime(a),
          actions: [button("返回番剧", { onclick: () => { step = 1; render(); } })] }));
        return;
      }
      if (step === 2) render();
    }

    function renderSearch() {
      const input = el("input", { class: "text-field", type: "search", placeholder: "番剧名称", autocomplete: "off" });
      input.value = keyword;
      const submit = () => { const v = input.value.trim(); if (v) doSearch(v); };
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); submit(); } });
      content.append(el("div", { class: "field-row", style: "margin-top:0" }, iconSvg("search"), input));
      const recent = danmakuSearchHistory();
      if (recent.length) {
        content.append(el("div", { class: "field-label" }, "最近搜索"),
          el("div", { class: "chips", style: "margin-top:8px" }, ...recent.map((kw) =>
            el("button", { class: "chip sl", type: "button", onclick: () => doSearch(kw) }, iconSvg("history"), kw))));
      }
      content.append(el("div", { class: "sheet-actions", style: "padding:20px 0 0" },
        button("取消", { variant: "text", onclick: close }),
        button("搜索", { variant: "filled", icon: "search", onclick: submit })));
      setTimeout(() => { try { input.focus(); } catch (_) {} }, 30);
    }
    function renderAnimes() {
      if (!animes.length) {
        content.append(emptyState({ icon: "search_off", title: "没有找到匹配的番剧", compact: true, actions: [button("返回搜索", { onclick: () => { step = 0; render(); } })] }));
        return;
      }
      content.append(splitList(animes.map((a) => splitRow(
        tile({ title: a.animeTitle, desc: a.typeDescription || (a.episodeCount ? a.episodeCount + " 集" : ""), chevron: true }),
        { onclick: () => pickAnime(a) })), { tight: true }));
    }
    function renderEpisodes() {
      if (!episodes.length) {
        content.append(emptyState({ icon: "subtitles", title: "这部番剧没有分集弹幕", compact: true, actions: [button("返回番剧", { onclick: () => { step = 1; render(); } })] }));
        return;
      }
      let filter = "";
      let range = null;   // [start, end] 1-based inclusive
      const total = episodes.length;
      const listNode = el("div", {});
      const countNode = el("div", { class: "t-label-large c-variant", style: "padding:12px 4px 4px" });
      const rows = () => {
        let list = episodes.map((e, i) => ({ e, n: i + 1 }));
        if (range) list = list.filter((x) => x.n >= range[0] && x.n <= range[1]);
        if (filter) list = list.filter((x) => (x.e.episodeTitle || "").toLowerCase().includes(filter) || String(x.n) === filter);
        return list;
      };
      const renderList = () => {
        listNode.innerHTML = "";
        const list = rows();
        countNode.textContent = list.length === total ? "共 " + total + " 集" : "显示 " + list.length + " 集，共 " + total + " 集";
        if (!list.length) { listNode.append(emptyState({ icon: "search_off", title: "没有匹配的分集", compact: true })); return; }
        listNode.append(splitList(list.map(({ e, n }) => splitRow(
          el("div", { class: "ep-row dm-ep-row" }, el("div", { class: "body" }, el("div", { class: "name" }, e.episodeTitle || ("第 " + n + " 话"))), iconSvg("chevron_right")),
          { onclick: () => { close(); opts.onPick({ episodeId: e.episodeId, animeId: anime.animeId, animeTitle: anime.animeTitle, episodeTitle: e.episodeTitle }); } })), { tight: true, r20: true }));
      };
      if (total > 25) {
        const f = el("input", { class: "text-field", type: "search", placeholder: "标题或集号", autocomplete: "off" });
        f.addEventListener("input", () => { filter = f.value.trim().toLowerCase(); renderList(); });
        const toolbar = el("div", { class: "field-row", style: "margin-top:0" }, f);
        if (total > 100) {
          const jump = el("input", { class: "text-field dm-jump", type: "number", placeholder: "集号", min: "1", max: String(total) });
          jump.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter") return;
            const n = parseInt(jump.value, 10);
            if (!n || n < 1 || n > total) { toast("集号范围：1–" + total); return; }
            close();
            const e = episodes[n - 1];
            opts.onPick({ episodeId: e.episodeId, animeId: anime.animeId, animeTitle: anime.animeTitle, episodeTitle: e.episodeTitle });
          });
          toolbar.append(jump);
          const chips = el("div", { class: "chips", style: "margin-top:8px" });
          const ranges = [null];
          for (let s = 1; s <= total; s += 100) ranges.push([s, Math.min(s + 99, total)]);
          const renderChips = () => {
            chips.innerHTML = "";
            for (const r of ranges) {
              const sel = (r === null && range === null) || (r && range && r[0] === range[0]);
              chips.append(filterChip(r ? r[0] + "-" + r[1] : "全部", sel, () => { range = r; renderChips(); renderList(); }));
            }
          };
          renderChips();
          content.append(toolbar, chips);
        } else {
          content.append(toolbar);
        }
      }
      content.append(countNode, listNode);
      renderList();
    }
    function render() {
      setHeader();
      content.innerHTML = "";
      if (step === 0) renderSearch();
      else if (step === 1) renderAnimes();
      else renderEpisodes();
    }
    render();
  });
}
