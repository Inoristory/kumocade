'use strict';

/**
 * 游戏页 preload
 *  - 注入悬浮控制条（Shadow DOM 隔离，不受页面 CSS / CSP 影响）
 *  - 加载遮罩 / 错误页
 *  - 全屏重挂载：页面进入 HTML 全屏后 HUD 依然可见
 *  - 鼠标侧键守卫（保留中键，原神/鸣潮的中键是元素视野）
 */

const { ipcRenderer, webFrame } = require('electron');

// ── 解析主进程传进来的平台信息 ──
function parsePlatformArg() {
  const arg = process.argv.find((a) => a.startsWith('--cp-platform='));
  if (!arg) return null;
  try {
    const b64 = arg.slice('--cp-platform='.length);
    return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
  } catch (e) {
    return null;
  }
}

const PLATFORM = parsePlatformArg() || {
  name: '云游戏',
  accent: '#4d7cfe',
  accent2: '#9d6bff',
  url: ''
};

const HUD_ENABLED = !process.argv.includes('--cp-hud=0');

const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const ACCENT = COLOR_RE.test(PLATFORM.accent || '') ? PLATFORM.accent : '#4d7cfe';
const ACCENT2 = COLOR_RE.test(PLATFORM.accent2 || '') ? PLATFORM.accent2 : '#9d6bff';

// ── 主世界音量钩子 ──
// Electron 没有「设置窗口音量」的 API，只能在页面里接管：
//   1) 直接改所有 <audio>/<video> 的 volume
//   2) 拦截 AudioNode.connect(destination)，中间插一个 GainNode，
//      这样走 WebAudio / WebRTC 的串流声音也能被缩放
// 必须在 preload 阶段注入主世界，晚于页面创建 AudioContext 就漏掉了。
const VOLUME_HOOK = `(function () {
  if (window.__cpVolReady) return;
  window.__cpVolReady = true;
  window.__cpVol = 1;
  window.__cpGains = [];

  function applyMedia() {
    try {
      var list = document.querySelectorAll('audio,video');
      for (var i = 0; i < list.length; i++) {
        try { list[i].volume = window.__cpVol; } catch (e) {}
      }
    } catch (e) {}
  }

  window.__cpSetVolume = function (v) {
    var x = Number(v);
    if (!isFinite(x)) return;
    window.__cpVol = Math.max(0, Math.min(1, x));
    applyMedia();
    for (var i = 0; i < window.__cpGains.length; i++) {
      try { window.__cpGains[i].gain.value = window.__cpVol; } catch (e) {}
    }
  };

  try {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && window.AudioNode) {
      var nativeConnect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (dest) {
        try {
          if (dest && this.context && dest === this.context.destination) {
            var ctx = this.context;
            if (!ctx.__cpGain) {
              ctx.__cpGain = ctx.createGain();
              ctx.__cpGain.gain.value = window.__cpVol;
              window.__cpGains.push(ctx.__cpGain);
              nativeConnect.call(ctx.__cpGain, dest);
            }
            var rest = Array.prototype.slice.call(arguments, 1);
            return nativeConnect.apply(this, [ctx.__cpGain].concat(rest));
          }
        } catch (e) {}
        return nativeConnect.apply(this, arguments);
      };
    }
  } catch (e) {}

  function boot() {
    applyMedia();
    // 低频补扫 + 播放事件补刀：页面后加载进来的媒体元素也能被覆盖到。
    // 原来用 MutationObserver 盯整棵 DOM，云游戏页（React + 公告轮播 + 弹层）
    // 节点变更很密，回调开销会持续累积；改成定时扫描后主线程压力小得多。
    setInterval(applyMedia, 3000);
    document.addEventListener('play', applyMedia, true);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();`;

try {
  webFrame.executeJavaScript(VOLUME_HOOK).catch(() => {});
} catch (e) {
  // 注入失败不影响 HUD，音量退化成只能静音
}

// ── 图标（统一 stroke 风格）──
const ICONS = {
  full:
    '<path d="M8 3H5.5A2.5 2.5 0 0 0 3 5.5V8M16 3h2.5A2.5 2.5 0 0 1 21 5.5V8M8 21H5.5A2.5 2.5 0 0 1 3 18.5V16M16 21h2.5a2.5 2.5 0 0 0 2.5-2.5V16"/>',
  reload:
    '<path d="M20.5 12a8.5 8.5 0 1 1-2.6-6.1"/><path d="M20.5 3.5V9H15"/>',
  home:
    '<path d="M3.5 10.8 12 3.5l8.5 7.3"/><path d="M5.8 9.6V20h12.4V9.6"/><path d="M10 20v-5.2h4V20"/>',
  clock:
    '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.2v5.1l3.3 2"/>',
  switch:
    '<rect x="2.8" y="7" width="12" height="10" rx="2.4"/><path d="M7.2 7V5.2A2.2 2.2 0 0 1 9.4 3h7.4a2.2 2.2 0 0 1 2.2 2.2v7.2a2.2 2.2 0 0 1-2.2 2.2h-2.2"/>',
  mute:
    '<path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/>',
  sound:
    '<path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 8.6a4.6 4.6 0 0 1 0 6.8"/><path d="M18.2 6.2a8 8 0 0 1 0 11.6"/>',
  close:
    '<path d="M18 6 6 18M6 6l12 12"/>',
  alert:
    '<path d="M12 3.6 2.8 20h18.4L12 3.6Z"/><path d="M12 9.5v4.6M12 17.2h.01"/>'
};

function icon(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

// ── 构建 HUD ──
function buildHud() {
  const body = document.body || document.documentElement;
  if (!body) return;

  const host = document.createElement('div');
  host.id = '__kumocade_hud__';
  host.style.cssText =
    'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';

  const shadow = host.attachShadow({ mode: 'closed' });

  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }

    .root {
      position: fixed; inset: 0; pointer-events: none;
      font-family: "Microsoft YaHei UI", "Segoe UI", "PingFang SC", system-ui, sans-serif;
      --accent: ${ACCENT};
      --accent2: ${ACCENT2};
    }

    /* 顶部中间热区：只认屏幕最上沿中段，避免整条顶边都被当成唤出入口 */
    .hot {
      position: absolute; top: 0; left: 50%; transform: translateX(-50%);
      width: min(480px, 70vw); height: 10px;
      pointer-events: auto; -webkit-app-region: no-drag;
    }

    /* 窗口模式：补一条真正的标题栏，否则无边框窗口没法拖动 */
    .winbar {
      position: absolute; top: 0; left: 0; right: 0; height: 28px;
      display: none; align-items: center; gap: 8px;
      padding: 0 6px 0 13px;
      background: rgba(11, 13, 19, 0.94);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid rgba(255, 255, 255, 0.065);
      -webkit-app-region: drag;
      pointer-events: auto;
    }
    .root.windowed .winbar { display: flex; }
    .root.windowed .hot { top: 28px; height: 8px; }

    .wb-dot {
      width: 6px; height: 6px; border-radius: 50%;
      background: var(--accent); box-shadow: 0 0 8px var(--accent);
      flex: none;
    }
    .wb-title {
      font-size: 11.5px; color: #aab4c8; letter-spacing: .3px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .wb-spacer { flex: 1; }
    .wb-btn {
      width: 30px; height: 22px; border: 0; border-radius: 5px;
      background: transparent; display: grid; place-items: center;
      cursor: pointer; color: #8b95a8;
      -webkit-app-region: no-drag;
      transition: background .14s ease, color .14s ease;
    }
    .wb-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
    .wb-btn.close:hover { background: #d13438; color: #fff; }
    .wb-btn svg {
      width: 11px; height: 11px; stroke: currentColor; fill: none;
      stroke-width: 1.4; stroke-linecap: round;
    }

    .bar {
      position: absolute; top: 14px; left: 50%;
      transform: translate(-50%, -84px);
      display: flex; align-items: center; gap: 4px;
      padding: 7px 10px 7px 15px;
      background: rgba(13, 15, 21, 0.84);
      backdrop-filter: blur(20px) saturate(1.5);
      -webkit-backdrop-filter: blur(20px) saturate(1.5);
      border: 1px solid rgba(255,255,255,0.09);
      border-radius: 999px;
      box-shadow: 0 14px 40px rgba(0,0,0,0.55), inset 0 1px 0 rgba(255,255,255,0.07);
      pointer-events: auto; opacity: 0;
      transition: transform .3s cubic-bezier(.22,.9,.28,1), opacity .22s ease;
      will-change: transform, opacity;
    }
    .bar.visible { transform: translate(-50%, 0); opacity: 1; }
    .root.windowed .bar { top: 40px; }

    .icon {
      width: 20px; height: 20px; border-radius: 6px;
      object-fit: cover; flex: none;
      background: var(--accent);
      box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.16), 0 0 10px rgba(0, 0, 0, 0.35);
    }
    .title {
      font-size: 12.5px; font-weight: 600; color: #e9edf4;
      letter-spacing: .3px; white-space: nowrap;
      margin-left: 7px; margin-right: 2px;
    }
    .divider { width: 1px; height: 16px; background: rgba(255,255,255,0.10); margin: 0 5px; flex: none; }

    .btn {
      width: 32px; height: 32px; border: 0; border-radius: 50%;
      background: transparent; color: #9aa4b4;
      display: grid; place-items: center; cursor: pointer;
      transition: background .15s ease, color .15s ease, transform .1s ease;
      flex: none; -webkit-app-region: no-drag;
    }
    .btn:hover { background: rgba(255,255,255,0.10); color: #fff; }
    .btn:active { transform: scale(.92); }
    .btn.accent:hover { background: color-mix(in srgb, var(--accent) 26%, transparent); color: #fff; }
    .btn.danger { color: #ff9d9d; }
    .btn.danger:hover { background: #c2352f; color: #fff; }

    /* 音量：点图标展开，条前的小喇叭切静音，拖动条本身调音量 */
    .vol { position: relative; display: flex; align-items: center; flex: none; }
    .vol-pop {
      position: absolute; top: 42px; left: 50%;
      transform: translateX(-50%) translateY(-4px) scale(.96);
      display: flex; align-items: center; gap: 9px;
      padding: 8px 13px 8px 8px; border-radius: 999px;
      background: rgba(13, 15, 21, 0.92);
      border: 1px solid rgba(255,255,255,0.10);
      box-shadow: 0 14px 34px rgba(0,0,0,.55);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      opacity: 0; pointer-events: none;
      transition: opacity .16s ease, transform .16s cubic-bezier(.22,.9,.28,1);
      -webkit-app-region: no-drag;
    }
    .vol.open .vol-pop { opacity: 1; pointer-events: auto; transform: translateX(-50%) translateY(0) scale(1); }
    .vol-icon {
      width: 26px; height: 26px; border: 0; border-radius: 50%;
      background: transparent; color: #9aa4b4;
      display: grid; place-items: center; cursor: pointer; flex: none;
      transition: background .14s ease, color .14s ease;
    }
    .vol-icon:hover { background: rgba(255,255,255,.10); color: #fff; }
    .vol-icon.accent { color: #ff9d9d; }
    .vol-icon svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .vol-range {
      -webkit-appearance: none; appearance: none;
      width: 112px; height: 4px; border-radius: 999px;
      background: rgba(255,255,255,.20); outline: none; cursor: pointer;
    }
    .vol-range::-webkit-slider-thumb {
      -webkit-appearance: none; appearance: none;
      width: 13px; height: 13px; border-radius: 50%;
      background: #fff; border: 0;
      box-shadow: 0 1px 5px rgba(0,0,0,.55);
    }
    .vol-num {
      font-size: 11px; color: #8b95a8; width: 22px; text-align: right;
      font-variant-numeric: tabular-nums; letter-spacing: .3px;
    }
    .btn svg { width: 17px; height: 17px; stroke: currentColor; fill: none; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }

    .toast {
      position: absolute; bottom: 44px; left: 50%;
      transform: translate(-50%, 18px);
      padding: 10px 18px; border-radius: 12px;
      background: rgba(13,15,21,0.9);
      border: 1px solid rgba(255,255,255,0.09);
      backdrop-filter: blur(16px);
      color: #dfe5ee; font-size: 12.5px; letter-spacing: .2px;
      opacity: 0; pointer-events: none;
      transition: transform .26s cubic-bezier(.22,.9,.28,1), opacity .2s ease;
      box-shadow: 0 10px 30px rgba(0,0,0,.45);
      white-space: nowrap;
    }
    .toast.show { transform: translate(-50%, 0); opacity: 1; }

    .cover {
      position: absolute; inset: 0;
      display: grid; place-content: center; justify-items: center; gap: 16px;
      background: radial-gradient(circle at 50% 44%, #13161e 0%, #05060a 72%);
      pointer-events: auto; transition: opacity .45s ease;
    }
    .cover.hidden { opacity: 0; pointer-events: none; }

    .spinner {
      width: 36px; height: 36px; border-radius: 50%;
      border: 2px solid rgba(255,255,255,0.10);
      border-top-color: var(--accent);
      animation: cp-spin .9s linear infinite;
    }
    @keyframes cp-spin { to { transform: rotate(360deg); } }

    .mark {
      width: 56px; height: 56px; border-radius: 17px;
      display: grid; place-items: center;
      font-size: 24px; font-weight: 700; color: #fff;
      background: linear-gradient(135deg, var(--accent), var(--accent2));
      box-shadow: 0 12px 34px color-mix(in srgb, var(--accent) 38%, transparent);
      letter-spacing: 0;
    }
    .cover-title { font-size: 16px; font-weight: 600; color: #eef2f8; letter-spacing: .5px; }
    .cover-sub { font-size: 12px; color: #6f7989; letter-spacing: .3px; }
    .err-title { font-size: 15px; font-weight: 600; color: #eef2f8; }
    .err-detail {
      max-width: 560px; font-size: 12px; line-height: 1.7; color: #7b8595;
      text-align: center; word-break: break-all;
    }
    .err-actions { display: flex; gap: 10px; margin-top: 6px; }
    .pill {
      padding: 8px 20px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.12);
      background: rgba(255,255,255,0.05); color: #d7dee9; font-size: 12px;
      cursor: pointer; transition: .15s ease; font-family: inherit;
    }
    .pill:hover { background: rgba(255,255,255,0.11); color: #fff; }
    .pill.primary { background: linear-gradient(135deg, var(--accent), var(--accent2)); border-color: transparent; color: #fff; }
    .pill.primary:hover { filter: brightness(1.1); }

    /* 失焦提示 */
    .unfocus {
      position: absolute; top: 0; left: 0; right: 0;
      height: 3px; background: linear-gradient(90deg, var(--accent), var(--accent2));
      opacity: 0; transition: opacity .2s ease;
    }
    .unfocus.on { opacity: .55; }
  `);

  shadow.adoptedStyleSheets = [style];

  const root = document.createElement('div');
  root.className = 'root';
  root.innerHTML = `
    <div class="hot"></div>
    <div class="unfocus"></div>
    <div class="winbar">
      <span class="wb-dot"></span>
      <span class="wb-title">${escapeHtml(PLATFORM.name || '云游戏')}</span>
      <span class="wb-spacer"></span>
      <button class="wb-btn" data-win="minimize" title="最小化">
        <svg viewBox="0 0 12 12"><path d="M2 6h8"/></svg>
      </button>
      <button class="wb-btn close" data-win="close" title="关闭">
        <svg viewBox="0 0 12 12"><path d="M2.6 2.6l6.8 6.8M9.4 2.6L2.6 9.4"/></svg>
      </button>
    </div>
    <div class="bar">
      <img class="icon" alt="" />
      <span class="title">${escapeHtml(PLATFORM.name || '云游戏')}</span>
      <span class="divider"></span>
      <button class="btn" data-act="fullscreen" title="切换全屏 · F11">${icon('full')}</button>
      <button class="btn" data-act="switch" title="切换到其它正在运行的游戏">${icon('switch')}</button>
      <div class="vol">
        <button class="btn" data-vol="toggle" title="音量">${icon('sound')}</button>
        <div class="vol-pop">
          <button class="vol-icon" data-act="mute" title="静音">${icon('sound')}</button>
          <input type="range" class="vol-range" min="0" max="100" step="1" value="100" />
          <span class="vol-num">100</span>
        </div>
      </div>
      <button class="btn" data-act="reload" title="刷新页面 · Ctrl+Shift+R">${icon('reload')}</button>
      <button class="btn" data-act="stats" title="本次游玩时长">${icon('clock')}</button>
      <button class="btn" data-act="back" title="返回启动器，游戏继续跑">${icon('home')}</button>
      <button class="btn danger" data-act="close" title="关闭游戏 · Alt+F4">${icon('close')}</button>
    </div>
    <div class="toast"></div>
    <div class="cover">
      <div class="spinner"></div>
      <div class="cover-title">${escapeHtml(PLATFORM.name || '云游戏')}</div>
      <div class="cover-sub">正在连接云端串流…</div>
    </div>
  `;
  shadow.appendChild(root);

  body.appendChild(host);

  // ── 元素引用 ──
  const bar = shadow.querySelector('.bar');
  const hot = shadow.querySelector('.hot');
  const toastEl = shadow.querySelector('.toast');
  const cover = shadow.querySelector('.cover');
  const unfocus = shadow.querySelector('.unfocus');

  // 平台图标：远程页面加载不了本地文件，向主进程要 base64
  const iconEl = shadow.querySelector('.icon');
  if (iconEl) {
    ipcRenderer.invoke('cp:avatar').then((src) => {
      if (src && iconEl.isConnected) iconEl.src = src;
    }).catch(() => {});
  }

  // ── 窗口模式标题栏 ──
  const winbar = shadow.querySelector('.winbar');

  if (winbar) {
    winbar.addEventListener('click', (e) => {
      const btn = e.target.closest('.wb-btn');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      ipcRenderer.send('cp:window', btn.dataset.win);
    });

    winbar.addEventListener('mousedown', (e) => {
      if (e.target.closest('.wb-btn')) e.preventDefault();
    });
  }

  // ── 控制条显隐 ──
  let hideTimer = null;
  let barHover = false;

  function showBar(ms = 3000) {
    bar.classList.add('visible');
    clearTimeout(hideTimer);
    // 鼠标正悬在控制条上就不设超时，让它一直待着
    if (barHover) return;
    // 必须有兜底超时：ms <= 0 时会退化成「永不隐藏」，
    // 鼠标从顶部划过去一次，控制条就再也收不回来了
    hideTimer = setTimeout(hideBar, ms > 0 ? ms : 2400);
  }

  function hideBar() {
    bar.classList.remove('visible');
    clearTimeout(hideTimer);
    hideTimer = null;
  }

  hot.addEventListener('mouseenter', () => showBar(2400));
  bar.addEventListener('mouseenter', () => {
    barHover = true;
    clearTimeout(hideTimer);
  });
  bar.addEventListener('mouseleave', () => {
    barHover = false;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hideBar, 900);
  });

  // ── Toast ──
  let toastTimer = null;
  function toast(text) {
    toastEl.textContent = text;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
  }

  // ── 按钮动作 ──
  bar.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.dataset.act;
    ipcRenderer.send('cp:game-action', { action: act });
    const vol = bar.querySelector('.vol');
    if (vol) vol.classList.remove('open');
    if (act !== 'back' && act !== 'close' && act !== 'mute') showBar(2200);
  });

  // ── 音量 ──
  const volWrap = bar.querySelector('.vol');
  const volToggle = bar.querySelector('[data-vol="toggle"]');
  const volRange = bar.querySelector('.vol-range');
  const volNum = bar.querySelector('.vol-num');

  // 每个平台各自记住音量，下次进游戏还原
  const VOL_KEY = 'cp:volume:' + (PLATFORM.id || 'default');
  let volume = 1;
  try {
    // 注意：没有记录时 getItem 返回 null，而 Number(null) === 0，
    // 直接 Number() 会让首次进入的平台音量变成 0。必须先判 null。
    const raw = localStorage.getItem(VOL_KEY);
    if (raw !== null) {
      const saved = Number(raw);
      if (Number.isFinite(saved) && saved >= 0 && saved <= 1) volume = saved;
    }
  } catch (err) {}

  function syncVolumeUi() {
    const pct = Math.round(volume * 100);
    if (volRange) volRange.value = String(pct);
    if (volNum) volNum.textContent = String(pct);
  }

  function pushVolume() {
    syncVolumeUi();
    ipcRenderer.send('cp:volume', volume);
  }

  if (volToggle && volWrap) {
    volToggle.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      volWrap.classList.toggle('open');
      showBar(2400);
    });
    // 点控制条其它地方时把音量条收起来
    bar.addEventListener('click', (e) => {
      if (!e.target.closest('.vol')) volWrap.classList.remove('open');
    });
  }

  if (volRange) {
    volRange.addEventListener('input', () => {
      volume = Math.max(0, Math.min(1, Number(volRange.value) / 100));
      if (volNum) volNum.textContent = volRange.value;
      ipcRenderer.send('cp:volume', volume);
    });
    volRange.addEventListener('change', () => {
      try { localStorage.setItem(VOL_KEY, String(volume)); } catch (err) {}
    });
    // 别让拖动被控制条的 mousedown 阻止
    volRange.addEventListener('mousedown', (e) => e.stopPropagation());
  }

  syncVolumeUi();
  setTimeout(pushVolume, 600);
  setTimeout(pushVolume, 3000);

  // 阻止点击控制条时把焦点丢给页面
  bar.addEventListener('mousedown', (e) => e.preventDefault());

  // ── 状态同步 ──
  ipcRenderer.on('cp:status', (e, payload) => {
    if (!payload) return;
    if (payload.state === 'ready') {
      cover.classList.add('hidden');
      if (typeof payload.fullscreen === 'boolean') setWindowMode(!payload.fullscreen);
    } else if (payload.state === 'loading') {
      cover.classList.remove('hidden');
    } else if (payload.state === 'error') {
      renderError(payload);
    } else if (payload.state === 'crashed') {
      renderError({ desc: '渲染进程已崩溃：' + (payload.reason || 'unknown') });
    } else if (payload.state === 'fullscreen') {
      setWindowMode(!payload.value);
    }
  });

  // ── 静音状态 ──
  const muteBtn = bar.querySelector('.vol-icon');

  function paintMute(muted) {
    if (!muteBtn) return;
    muteBtn.innerHTML = icon(muted ? 'mute' : 'sound');
    muteBtn.title = muted ? '已静音，点击恢复声音' : '静音当前窗口';
    muteBtn.classList.toggle('accent', !!muted);
  }

  ipcRenderer.on('cp:muted', (e, muted) => paintMute(!!muted));

  // ── 窗口模式：显示标题栏，热区下移（无边框窗口在窗口模式下没法拖） ──
  function setWindowMode(on) {
    root.classList.toggle('windowed', !!on);
  }

  ipcRenderer.on('cp:toast', (e, payload) => {
    if (payload && payload.text) toast(payload.text);
  });

  ipcRenderer.on('cp:hud-ping', () => showBar(3600));
  ipcRenderer.on('cp:hud-hide', () => hideBar());

  // ── 错误页 ──
  function renderError(payload) {
    cover.classList.remove('hidden');
    cover.innerHTML = `
      <div class="mark" style="background:linear-gradient(135deg,#3a4152,#22262f);box-shadow:none;">${icon('alert')}</div>
      <div class="err-title">串流页面加载失败</div>
      <div class="err-detail">
        错误码 ${escapeHtml(String(payload.code ?? '-'))} · ${escapeHtml(String(payload.desc || '未知错误'))}<br/>
        ${payload.url ? escapeHtml(String(payload.url)) : ''}
      </div>
      <div class="err-actions">
        <button class="pill primary" data-err="retry">重试</button>
        <button class="pill" data-err="home">返回启动器</button>
        <button class="pill" data-err="devtools">打开开发者工具</button>
      </div>
    `;
    cover.querySelectorAll('.pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = btn.dataset.err;
        if (a === 'retry') ipcRenderer.send('cp:game-action', { action: 'reload' });
        if (a === 'home') ipcRenderer.send('cp:game-action', { action: 'home' });
        if (a === 'devtools') ipcRenderer.send('cp:game-action', { action: 'devtools' });
      });
    });
  }

  // ── 窗口失焦提示 ──
  window.addEventListener('blur', () => unfocus.classList.add('on'));
  window.addEventListener('focus', () => unfocus.classList.remove('on'));

  // ── HTML 全屏时把 HUD 搬进全屏元素，避免被隐藏 ──
  document.addEventListener('fullscreenchange', () => {
    const fsEl = document.fullscreenElement;
    if (fsEl && !['VIDEO', 'IMG', 'CANVAS'].includes(fsEl.tagName)) {
      if (host.parentNode !== fsEl) fsEl.appendChild(host);
    } else if (!fsEl) {
      if (host.parentNode !== document.documentElement) document.documentElement.appendChild(host);
    }
  });

  // ── 防止页面替换 DOM 把 HUD 冲掉 ──
  setInterval(() => {
    if (!host.isConnected) {
      (document.fullscreenElement || document.documentElement).appendChild(host);
    }
  }, 1500);

  // 首次进入的快捷键提示
  showBar(5200);
  setTimeout(() => {
    toast('Ctrl+Shift+Tab 呼出控制条 · F11 全屏 · Ctrl+Shift+B 释放输入法');
  }, 900);
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

// ── 鼠标：只挡侧键（前进/后退），中键与右键交给游戏 ──
function installMouseGuard() {
  const blockSide = (e) => {
    if (e.button === 3 || e.button === 4) {
      e.preventDefault();
      e.stopPropagation();
    }
  };
  window.addEventListener('mousedown', blockSide, true);
  window.addEventListener('auxclick', blockSide, true);
}

// ── 光标锁定状态：告诉主进程页面当前是否握着 Pointer Lock ──
// 游玩时平台自己锁鼠标，主进程不插手；一进菜单平台就释放，这时需要它补位把光标框住。
function installPointerLockBridge() {
  const report = () => {
    try { ipcRenderer.send('cp:pointer-lock', !!document.pointerLockElement); } catch (err) {}
  };
  document.addEventListener('pointerlockchange', report);
  document.addEventListener('pointerlockerror', () => {
    try { ipcRenderer.send('cp:pointer-lock', false, true); } catch (err) {}
  });
  report();

  // 按下 Alt 就先自己把指针锁定放掉。
  // Alt+Tab 里 Tab 那一下会被系统先吃掉，应用收不到；但 Alt 那一按能收到，
  // 而且人手按 Alt+Tab 时 Alt 一定先落下，这里退锁就发生在窗口失焦之前。
  // 客户端读 document.hasFocus() 区分「用户主动退出」和「被动切走」，
  // 此刻窗口还有焦点，于是它按正常退出游玩态处理，不会给云端补一个 Esc。
  // 顺带还能对上云游戏自己「按 Alt 唤出鼠标」的习惯：退了锁，指针就出来了。
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Alt' || e.repeat) return;
    if (!document.pointerLockElement) return;
    try { document.exitPointerLock(); } catch (err) {}
  }, true);

  installFocusGuard();
}

// exitPointerLock 是异步落地的，手快时 Alt 和 Tab 挨得太近，窗口可能先失焦。
// 那样客户端读到的还是 hasFocus() === false，照样补 Esc。
// 所以在 Alt 之后的一小段时间里，把主世界的 hasFocus() 稳定成 true：
// 无论客户端在哪个时刻读，看到的都是「用户自己要退出」，而不是「被切走」。
// 时间窗之外一律走原生实现，不改变页面任何既有行为。
function installFocusGuard() {
  const src = `(() => {
    let until = 0;
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Alt' && !e.repeat) until = Date.now() + 1500;
    }, true);
    const orig = Document.prototype.hasFocus;
    Document.prototype.hasFocus = function () {
      if (Date.now() < until) return true;
      return orig.call(this);
    };
    return true;
  })()`;
  try {
    const { webFrame } = require('electron');
    webFrame.executeJavaScript(src).then(() => {
      try { ipcRenderer.send('cp:focus-guard', true); } catch (err) {}
    }).catch(() => {
      try { ipcRenderer.send('cp:focus-guard', false); } catch (err) {}
    });
  } catch (err) {
    try { ipcRenderer.send('cp:focus-guard', false); } catch (e2) {}
  }
}

// ── 启动 ──
function boot() {
  installMouseGuard();
  installPointerLockBridge();
  if (HUD_ENABLED) {
    try {
      buildHud();
    } catch (err) {
      console.error('[Kumocade] HUD 注入失败:', err);
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
