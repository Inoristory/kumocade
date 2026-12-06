'use strict';

/* ══════════════════════════════════════════════
   Kumocade启动器渲染进程
   ══════════════════════════════════════════════ */

const api = window.kumocade;

const GROUPS = (window.CP_PLATFORMS && window.CP_PLATFORMS.GROUPS) ||
  ['全部', '米哈游', '库洛', '综合平台', '最近玩过', '自定义'];

const QUICK_TIPS = (window.CP_PLATFORMS && window.CP_PLATFORMS.QUICK_TIPS) || [];

const state = {
  platforms: [],
  running: [],
  group: '全部',
  query: '',
  settings: {},
  meta: {},
  editing: null
};

const ICON_PLAY = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7L8 5Z"/></svg>';
const ICON_ARROW = '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
const ICON_MUTE = '<svg viewBox="0 0 24 24"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="m16 9.5 5 5M21 9.5l-5 5"/></svg>';
const ICON_SOUND = '<svg viewBox="0 0 24 24"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 8.6a4.6 4.6 0 0 1 0 6.8"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>';

// ── DOM ──
const $ = (sel) => document.querySelector(sel);
const grid = $('#grid');
const nav = $('#nav');
const emptyEl = $('#empty');
const emptyText = $('#empty-text');
const emptySub = $('#empty-sub');
const sectionTitle = $('#section-title');
const sectionSub = $('#section-sub');
const searchInput = $('#search-input');
const drawer = $('#drawer');
const scrim = $('#scrim');
const modal = $('#modal');
const appToast = $('#app-toast');
// 当前可见卡片的索引：运行状态刷新时按 id 直接取，避免每次全量 querySelectorAll
const cardEls = new Map();

// ── 工具 ──
function esc(str) {
  return String(str == null ? '' : str).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[c]);
}

function relTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return '刚刚玩过';
  if (min < 60) return min + ' 分钟前';
  const hour = Math.floor(min / 60);
  if (hour < 24) return hour + ' 小时前';
  const day = Math.floor(hour / 24);
  if (day < 30) return day + ' 天前';
  return new Date(ts).toLocaleDateString('zh-CN');
}

let toastTimer = null;
function toast(text) {
  appToast.textContent = text;
  appToast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => appToast.classList.remove('show'), 2400);
}

function fmtClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 实例内存：MB → 1.2G / 860M */
function fmtMem(mb) {
  const n = Number(mb) || 0;
  if (n < 1) return '';
  return n >= 1024 ? (n / 1024).toFixed(1) + 'G' : n + 'M';
}

function fmtShort(seconds) {
  if (!seconds) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return m > 0 ? `${h} 时 ${m} 分` : `${h} 小时`;
  if (m > 0) return `${m} 分钟`;
  return `${seconds} 秒`;
}

/** 给元素挂一张头像图，加载成功才显示，失败则保留文字底色兜底 */
function attachAvatar(host, p) {
  if (!host) return;
  const src = p.avatar;
  if (!src) return;

  const img = new Image();
  img.alt = '';
  img.decoding = 'async';
  img.onload = () => {
    const fb = host.querySelector('.fallback');
    if (fb) fb.style.display = 'none';
    host.appendChild(img);
  };
  img.onerror = () => { /* 保留 fallback */ };
  img.src = src;
}

// ── 数据加载 ──
async function loadPlatforms() {
  state.platforms = await api.platforms();
  renderNav();
  renderGrid();
  renderStats();
}

// ── 多开：运行中实例 ──
async function refreshRunning() {
  state.running = await api.running();
  renderRunning();
  applyRunningState();
  renderStats();
}

/** 列表结构签名：内存数字和时长不算在内，它们单独刷新 */
let lastRunSig = '';

function runRowSig(r) {
  return [r.winId, r.label, r.kind, r.muted ? 1 : 0, r.focused ? 1 : 0, r.accent, r.accent2].join('~');
}

function renderRunning() {
  const section = $('#running');
  const list = $('#running-list');
  const n = state.running.length;

  section.hidden = n === 0;
  $('#run-count').textContent = n;
  if (!n) {
    list.innerHTML = '';
    lastRunSig = '';
    return;
  }

  // 结构没变就只改数字，避免每次状态推送都重建 DOM、重新解码头像
  const sig = state.running.map(runRowSig).join('|');
  if (sig === lastRunSig) {
    Array.prototype.forEach.call(list.children, (el, i) => {
      const r = state.running[i];
      if (!r) return;
      el.classList.toggle('active', !!r.focused);
      const mem = el.querySelector('.run-mem');
      if (mem) mem.textContent = fmtMem(r.memMB);
    });
    return;
  }
  lastRunSig = sig;

  list.innerHTML = '';

  state.running.forEach((r) => {
    const item = document.createElement('div');
    item.className = 'run-item' + (r.focused ? ' active' : '');
    item.style.setProperty('--c1', r.accent);
    item.style.setProperty('--c2', r.accent2);
    item.title = r.label + ' · 点击切回';

    item.innerHTML = `
      <span class="run-icon"><span class="fallback">${esc(r.glyph || '云')}</span></span>
      <span class="run-name">${esc(r.label)}${r.kind === 'external' ? '<span class="run-badge">PC</span>' : ''}</span>
      <span class="run-time">${fmtClock(Date.now() - r.startedAt)}</span>
      <span class="run-mem">${fmtMem(r.memMB)}</span>
      <span class="run-actions">
        <button class="run-btn" data-act="focus" title="切回游戏">${ICON_ARROW}</button>
        ${r.kind === 'external' ? '' : `<button class="run-btn ${r.muted ? 'on' : ''}" data-act="mute" title="${r.muted ? '恢复声音' : '静音'}">${r.muted ? ICON_MUTE : ICON_SOUND}</button>`}
        <button class="run-btn" data-act="close" title="关闭实例">${ICON_CLOSE}</button>
      </span>
    `;

    attachAvatar(item.querySelector('.run-icon'), r);

    item.addEventListener('click', async (e) => {
      const btn = e.target.closest('.run-btn');
      const act = btn ? btn.dataset.act : 'focus';

      if (act === 'focus') {
        await api.focusGame(r.winId);
        setTimeout(refreshRunning, 220);
      } else if (act === 'mute') {
        await api.muteGame(r.winId, !r.muted);
        await refreshRunning();
      } else if (act === 'close') {
        await api.closeGame(r.winId);
        setTimeout(refreshRunning, 320);
      }
    });

    list.appendChild(item);
  });
}

/** 把运行状态画到卡片上：绿点 + 右上角箭头变「切回」 */
function applyRunningState() {
  const ids = new Set(state.running.map((r) => r.platformId));

  cardEls.forEach((card, id) => {
    const running = ids.has(id);
    card.classList.toggle('running', running);

    const launch = card.querySelector('.card-launch');
    if (launch) {
      const want = running ? 'run' : 'idle';
      if (launch.dataset.state !== want) {
        launch.dataset.state = want;
        launch.innerHTML = running ? ICON_ARROW : ICON_PLAY;
      }
    }

    const row = card.querySelector('.card-title-row');
    if (!row) return;
    let dot = row.querySelector('.live-dot');
    if (running && !dot) {
      dot = document.createElement('span');
      dot.className = 'live-dot';
      row.insertBefore(dot, row.firstChild);
    } else if (!running && dot) {
      dot.remove();
    }
  });
}

// ── 统计条 ──
let lastStatsHtml = '';
function renderStats() {
  const host = $('#stats');
  if (!host) return;

  const totalSec = state.platforms.reduce((sum, p) => sum + (p.playSeconds || 0), 0);
  const played = state.platforms.filter((p) => p.playSeconds > 0);
  const totalH = Math.floor(totalSec / 3600);
  const totalM = Math.floor((totalSec % 3600) / 60);

  const totalValue = totalH > 0
    ? `${totalH}<span>小时</span>${totalM > 0 ? totalM + '<span>分</span>' : ''}`
    : `${totalM}<span>分钟</span>`;

  const latest = state.platforms
    .filter((p) => p.lastPlayed > 0)
    .sort((a, b) => b.lastPlayed - a.lastPlayed)[0];

  const groups = new Set(state.platforms.map((p) => p.group));

  const html = `
    <div class="stat primary">
      <div class="stat-label">累计游玩</div>
      <div class="stat-value">${totalSec ? totalValue : '0<span>分钟</span>'}</div>
      <div class="stat-hint">${played.length ? played.length + ' 个平台留有记录' : '还没有开始计时'}</div>
    </div>

    <div class="stat">
      <div class="stat-label">正在运行</div>
      <div class="stat-value">${state.running.length}<span>个实例</span></div>
      <div class="stat-hint">${state.running.length > 1 ? '已开启多开，注意分别登录' : state.running.length ? '单实例运行中' : '空闲，点卡片开玩'}</div>
    </div>

    <div class="stat rust">
      <div class="stat-label">平台接入</div>
      <div class="stat-value">${state.platforms.length}<span>个入口</span></div>
      <div class="stat-hint">${groups.size} 个分组</div>
    </div>

    <div class="stat">
      <div class="stat-label">最近游玩</div>
      <div class="stat-value" style="font-size:${latest && latest.name.length > 6 ? '17px' : '20px'}">
        ${latest ? esc(latest.name) : '—'}
      </div>
      <div class="stat-hint">${latest ? relTime(latest.lastPlayed) : '还没有记录'}</div>
    </div>
  `;

  // 内容没变就别重建，否则每次状态推送都会重播入场动画
  if (html !== lastStatsHtml) {
    lastStatsHtml = html;
    host.innerHTML = html;
  }

  const desc = $('#banner-desc');
  if (desc) {
    const n = state.platforms.length;
    const r = state.running.length;
    desc.textContent = r > 0
      ? `${n} 家平台，一个入口。当前 ${r} 个实例正在运行。`
      : `${n} 家平台，一个入口。快捷键、全屏、多开都已接管。`;
  }
}

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let themeMode = 'time';

/** 白天时段：6:00–18:00 用亮色，其余用暗色 */
const DAY_START = 6;
const DAY_END = 18;

function resolveTheme(mode) {
  if (mode === 'auto') return darkQuery.matches ? 'dark' : 'light';
  if (mode === 'time') {
    const h = new Date().getHours();
    return h >= DAY_START && h < DAY_END ? 'light' : 'dark';
  }
  return mode === 'dark' ? 'dark' : 'light';
}

/** 把主题落到 body 上，全套 CSS 变量一次切换 */
function applyTheme(mode) {
  themeMode = ['light', 'dark', 'auto', 'time'].includes(mode) ? mode : 'time';
  document.body.dataset.theme = resolveTheme(themeMode);
}

darkQuery.addEventListener('change', () => {
  if (themeMode === 'auto') applyTheme('auto');
});

// 按时间自动时，每分钟看一次有没有跨过白天/黑夜边界
setInterval(() => {
  if (themeMode === 'time') applyTheme('time');
}, 60 * 1000);

async function loadSettings() {
  const data = await api.getSettings();
  state.settings = data.settings || {};
  state.meta = data;

  document.querySelectorAll('.switch[data-key]').forEach((el) => {
    el.checked = !!state.settings[el.dataset.key];
  });

  const uaInput = $('#ua-input');
  uaInput.value = state.settings.customUA || '';
  $('#ua-hint').textContent = state.settings.customUA
    ? '当前使用自定义 UA'
    : '留空则自动伪装成 Chrome ' + String(data.chrome || '').split('.')[0];

  const perf = $('#perf-mode');
  if (perf) perf.value = state.settings.performanceMode || 'balanced';

  const maxInst = $('#max-instances');
  if (maxInst) maxInst.value = String(state.settings.maxInstances || 4);

  const lbSel = $('#launcher-behavior');
  if (lbSel) lbSel.value = state.settings.launcherOnLaunch || 'minimize';

  const themeSel = $('#theme-mode');
  if (themeSel) themeSel.value = state.settings.theme || 'time';
  applyTheme(state.settings.theme || 'time');

  const proxyMode = $('#proxy-mode');
  if (proxyMode) {
    proxyMode.value = state.settings.proxyMode || 'direct';
    $('#proxy-row').hidden = proxyMode.value !== 'manual';
  }
  const proxyRules = $('#proxy-rules');
  if (proxyRules) proxyRules.value = state.settings.proxyRules || '';

  $('#about').innerHTML =
    `Kumocade <b>v${esc(data.version)}</b><br/>` +
    `Electron <b>${esc(data.electron)}</b> · Chromium <b>${esc(String(data.chrome).split('.')[0])}</b><br/>` +
    `配置目录 <b>${esc(data.userData)}</b>`;
}

// ── 筛选 ──
function countOf(group) {
  if (group === '全部') return state.platforms.length;
  if (group === '最近玩过') return state.platforms.filter((p) => p.lastPlayed > 0).length;
  if (group === '自定义') return state.platforms.filter((p) => p.custom).length;
  return state.platforms.filter((p) => p.group === group).length;
}

function renderNav() {
  nav.innerHTML = '';
  GROUPS.forEach((group) => {
    const count = countOf(group);
    if (group === '自定义' && count === 0) return;

    const btn = document.createElement('button');
    btn.className = 'filter-btn' + (state.group === group ? ' active' : '');
    btn.dataset.group = group;
    btn.innerHTML = `${esc(group)}<span class="count">${count}</span>`;
    btn.addEventListener('click', () => {
      state.group = group;
      renderNav();
      renderGrid();
    });
    nav.appendChild(btn);
  });
}

// ── 过滤 ──
function filtered() {
  let list = state.platforms.slice();

  if (state.group === '最近玩过') {
    list = list.filter((p) => p.lastPlayed > 0)
      .sort((a, b) => b.lastPlayed - a.lastPlayed);
  } else if (state.group === '自定义') {
    list = list.filter((p) => p.custom);
  } else if (state.group !== '全部') {
    list = list.filter((p) => p.group === state.group);
  }

  const q = state.query.trim().toLowerCase();
  if (q) {
    list = list.filter((p) => {
      const hay = [p.name, p.sub, p.group, p.note, (p.tags || []).join(' ')]
        .join(' ').toLowerCase();
      return hay.includes(q);
    });
  }

  return list;
}

// ── 卡片 ──
function renderGrid() {
  const list = filtered();

  sectionTitle.textContent = state.group === '全部' ? '全部平台' : state.group;
  sectionSub.textContent = state.query
    ? `搜索「${state.query}」· 命中 ${list.length} 个`
    : `${list.length} 个云游戏入口${state.group === '全部' ? ' · 点开即玩，无需下载' : ''}`;

  grid.innerHTML = '';
  cardEls.clear();

  if (!list.length) {
    emptyEl.hidden = false;
    if (state.query) {
      emptyText.textContent = '没有匹配的平台';
      emptySub.textContent = `换个关键词试试，或清空「${state.query}」`;
    } else if (state.group === '最近玩过') {
      emptyText.textContent = '还没有游玩记录';
      emptySub.textContent = '随便开一局，这里就会显示最近玩过的平台';
    } else {
      emptyText.textContent = '这里还是空的';
      emptySub.textContent = '点上面的「全部」看看其他平台';
    }
    return;
  }

  emptyEl.hidden = true;

  // 首屏让卡片逐个上浮；之后换分组/搜索只做很轻的淡入，避免整片重排观感拖沓
  const firstPaint = !grid.dataset.painted;
  grid.dataset.painted = '1';

  const frag = document.createDocumentFragment();

  list.forEach((p, i) => {
    const card = document.createElement('article');
    card.className = 'card' + (p.custom ? ' custom' : '') + (firstPaint ? '' : ' quick');
    card.dataset.id = p.id;
    card.style.setProperty('--c1', p.accent || '#33544a');
    card.style.setProperty('--c2', p.accent2 || '#a9552f');
    if (firstPaint) card.style.animationDelay = Math.min(i * 26, 320) + 'ms';

    const tags = (p.tags || []).slice(0, 3)
      .map((t) => `<span class="tag">${esc(t)}</span>`).join('');

    const recent = p.playSeconds
      ? `累计 ${fmtShort(p.playSeconds)}`
      : (p.lastPlayed ? relTime(p.lastPlayed) : '尚未开玩');

    const externalBadge = p.kind === 'external'
      ? '<span class="card-badge" title="调用本地官方客户端">PC 客户端</span>'
      : '';

    card.innerHTML = `
      <div class="card-avatar">
        <span class="fallback">${esc(p.glyph || (p.name || '云').slice(0, 1))}</span>
      </div>
      <div class="card-body">
        <div class="card-title-row">
          <span class="card-title">${esc(p.name)}</span>
          ${externalBadge}
        </div>
        <div class="card-sub">${esc(p.sub || p.note || '')}</div>
        <div class="card-tags">${tags}</div>
        <div class="card-foot">
          <span class="card-group">${esc(p.group)}</span>
          <span class="card-recent">${esc(recent)}</span>
        </div>
      </div>
      <div class="card-launch">${ICON_PLAY}</div>
    `;

    attachAvatar(card.querySelector('.card-avatar'), p);

    card.addEventListener('click', (e) => {
      startGame(p, card, { newInstance: e.ctrlKey || e.shiftKey || e.metaKey });
    });

    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCardMenu(e.clientX, e.clientY, p);
    });

    frag.appendChild(card);
    cardEls.set(p.id, card);
  });

  // 一次性插入，避免逐个 append 触发多次重排
  grid.appendChild(frag);

  applyRunningState();
}

async function startGame(p, card, options = {}) {
  if (card) card.classList.add('busy');
  try {
    const res = await api.launch(p.id, options);
    if (!res || !res.ok) {
      if (res && res.needInstall) {
        await handleNeedInstall(p, res);
      } else {
        toast((res && res.error) || '启动失败，请检查网络或网址');
      }
      if (card) card.classList.remove('busy');
      return;
    }
    if (res.reused) {
      toast(`已切回《${p.name}》`);
    } else if (res.kind === 'external') {
      toast(`已启动《${p.name}》官方客户端`);
    } else if (res.instanceIndex > 0) {
      toast(`《${p.name}》第 ${res.instanceIndex + 1} 个实例已启动`);
    }
    setTimeout(refreshRunning, 420);
  } catch (err) {
    toast('启动失败：' + err.message);
  } finally {
    if (card) setTimeout(() => card.classList.remove('busy'), 1400);
  }
}

/** 外部客户端没找到：先补一次探测（含注册表），再引导去下载 */
async function handleNeedInstall(p, res) {
  let det = null;
  try {
    det = await api.detectExternal(p.id);
  } catch (e) {}

  if (det && det.found) {
    const again = await api.launch(p.id, {});
    if (again && again.ok) {
      toast(`已定位客户端，正在启动《${p.name}》`);
      setTimeout(refreshRunning, 420);
      return;
    }
  }

  toast(`未检测到《${p.name}》官方客户端，正在打开发布页`);
  if (res.downloadUrl) api.openExternal(res.downloadUrl);
}

// ── 卡片右键菜单 ──
function hideCtxMenu() {
  const menu = $('#ctxmenu');
  menu.hidden = true;
  menu.innerHTML = '';
}

function openCardMenu(x, y, p) {
  const menu = $('#ctxmenu');
  const running = state.running.filter((r) => r.platformId === p.id);
  const items = [];

  const add = (label, fn, k, danger) => items.push({ label, fn, k, danger });
  const sep = () => items.push({ sep: true });
  const isExternal = p.kind === 'external';

  add('打开', () => startGame(p, null, {}));

  if (running.length) {
    add('切回已开的窗口', async () => {
      await api.focusGame(running[0].winId);
      setTimeout(refreshRunning, 220);
    });
  }

  if (isExternal) {
    add('重新检测客户端位置', async () => {
      const det = await api.detectExternal(p.id);
      if (det && det.found) toast('已定位客户端：' + det.exePath);
      else toast('未找到官方客户端，请先安装');
    });
  } else {
    add('新开一个实例（独立登录）', () => startGame(p, null, { newInstance: true }), 'Ctrl+点击');
    add('新开一个实例（共用登录）', () => startGame(p, null, { newInstance: true, sharedSession: true }));
  }

  sep();

  if (p.custom) {
    add('编辑平台', () => openModal(p));
    add('删除平台', async () => {
      const res = await api.removePlatform(p.id);
      if (res && res.ok) {
        await loadPlatforms();
        toast('已删除');
      }
    }, null, true);
  } else {
    add('复制为自定义平台', () => openModal(cloneAsCustom(p)));
  }

  menu.innerHTML = items.map((it, i) => {
    if (it.sep) return '<div class="ctx-sep"></div>';
    const k = it.k ? `<span class="k">${esc(it.k)}</span>` : '';
    return `<div class="ctx-item${it.danger ? ' danger' : ''}" data-i="${i}">${esc(it.label)}${k}</div>`;
  }).join('');

  menu.hidden = false;

  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 10) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - rect.height - 10) + 'px';

  menu.querySelectorAll('.ctx-item').forEach((el) => {
    el.addEventListener('click', () => {
      const it = items[Number(el.dataset.i)];
      hideCtxMenu();
      if (it && it.fn) it.fn();
    });
  });
}

function cloneAsCustom(p) {
  return {
    id: '',
    name: p.name + ' 副本',
    sub: p.sub,
    group: '自定义',
    url: p.url,
    accent: p.accent,
    accent2: p.accent2,
    glyph: p.glyph,
    avatar: p.avatar,
    note: p.note,
    tags: p.tags
  };
}

// ── 抽屉 ──
function openDrawer() {
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
  scrim.hidden = false;
  refreshCacheSize();
}

// 设置抽屉里的「网页缓存」：打开时统计一次，清理后重算
async function refreshCacheSize() {
  const el = $('#cache-size');
  if (!el) return;
  try {
    const info = await api.cacheInfo();
    const mb = Math.round((info.bytes || 0) / 1048576);
    el.textContent = mb > 0
      ? `${info.partitions} 个分区 · 约 ${mb} MB`
      : '暂无缓存';
  } catch (e) {
    el.textContent = '统计失败';
  }
}

function closeDrawer() {
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  scrim.hidden = true;
}

function renderKeyList() {
  $('#keylist').innerHTML = QUICK_TIPS.map((k) => `
    <div class="keyrow">
      <span class="keycap">${esc(k.key)}</span>
      <span class="keydesc">${esc(k.desc)}</span>
    </div>
  `).join('') + `
    <div class="keyrow">
      <span class="keycap">Ctrl+Shift+Q</span>
      <span class="keydesc">关闭当前游戏返回启动器</span>
    </div>
    <div class="keyrow">
      <span class="keycap">Alt+F4</span>
      <span class="keydesc">关闭当前游戏（控制条最右侧 ✕ 效果相同）</span>
    </div>
    <div class="keyrow">
      <span class="keycap">Ctrl+Alt+Q</span>
      <span class="keydesc">强制结束当前游戏，页面卡死时用</span>
    </div>
    <div class="keyrow">
      <span class="keycap">鼠标移到顶部</span>
      <span class="keydesc">呼出悬浮控制条</span>
    </div>
  `;
}

// ── 平台弹窗 ──
function openModal(platform) {
  state.editing = platform || { id: '', name: '', url: '', glyph: '', accent: '#33544a', accent2: '#a9552f', note: '' };

  const isEdit = !!state.editing.id;
  $('#modal-title').textContent = isEdit ? '编辑平台' : '添加自定义平台';
  $('#f-name').value = state.editing.name || '';
  $('#f-url').value = state.editing.url || '';
  $('#f-glyph').value = state.editing.glyph || '';
  $('#f-accent').value = state.editing.accent || '#33544a';
  $('#f-accent2').value = state.editing.accent2 || '#a9552f';
  $('#f-note').value = state.editing.note || '';
  $('#f-delete').hidden = !isEdit;

  modal.hidden = false;
  setTimeout(() => $('#f-name').focus(), 60);
}

function closeModal() {
  modal.hidden = true;
  state.editing = null;
}

async function savePlatform() {
  const name = $('#f-name').value.trim();
  let url = $('#f-url').value.trim();

  if (!name) return toast('请填写平台名称');
  if (!url) return toast('请填写网址');
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;

  try {
    new URL(url);
  } catch (e) {
    return toast('网址格式不正确');
  }

  const payload = {
    id: state.editing && state.editing.id ? state.editing.id : 'custom-' + Date.now(),
    name,
    url,
    glyph: ($('#f-glyph').value.trim() || name.slice(0, 1)),
    accent: $('#f-accent').value,
    accent2: $('#f-accent2').value,
    note: $('#f-note').value.trim(),
    sub: 'Custom Entry',
    tags: ['自定义'],
    group: '自定义'
  };

  const res = await api.savePlatform(payload);
  if (res && res.ok) {
    closeModal();
    await loadPlatforms();
    toast('已保存');
  } else {
    toast((res && res.error) || '保存失败');
  }
}

async function deletePlatform() {
  if (!state.editing || !state.editing.id) return;
  const res = await api.removePlatform(state.editing.id);
  if (res && res.ok) {
    closeModal();
    if (state.group === '自定义') state.group = '全部';
    await loadPlatforms();
    toast('已删除');
  }
}

// ── 事件绑定 ──
function bindEvents() {
  // 窗口
  $('#win-min').addEventListener('click', () => api.minimize());
  $('#win-max').addEventListener('click', () => api.maximize());
  $('#win-close').addEventListener('click', () => api.close());

  // 搜索
  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = searchInput.value;
      renderGrid();
    }, 110);
  });

  // 抽屉
  $('#btn-settings').addEventListener('click', openDrawer);
  $('#drawer-close').addEventListener('click', closeDrawer);
  scrim.addEventListener('click', closeDrawer);

  // 设置开关
  document.querySelectorAll('.switch[data-key]').forEach((el) => {
    el.addEventListener('change', async () => {
      const key = el.dataset.key;
      const patch = {};
      patch[key] = el.checked;
      await api.setSettings(patch);
      state.settings[key] = el.checked;
      if (key === 'hardwareAcceleration') {
        toast('硬件加速设置将在重启应用后生效');
      }
    });
  });

  // UA
  const uaInput = $('#ua-input');
  uaInput.addEventListener('change', async () => {
    const val = uaInput.value.trim();
    await api.setSettings({ customUA: val });
    $('#ua-hint').textContent = val ? '当前使用自定义 UA' : '留空则自动伪装成 Chrome ' + String(state.meta.chrome || '').split('.')[0];
    toast('已保存，重启游戏窗口后生效');
  });

  // 性能模式
  const perfSelect = $('#perf-mode');
  if (perfSelect) {
    perfSelect.addEventListener('change', async () => {
      const val = perfSelect.value;
      await api.setSettings({ performanceMode: val });
      state.settings.performanceMode = val;
      toast(
        val === 'saver' ? '省电：上限 30 帧，后台 15 帧'
          : val === 'quality' ? '画质：不限制帧率'
            : '均衡：只压后台帧率'
      );
    });
  }

  // 实例上限
  const maxSelect = $('#max-instances');
  if (maxSelect) {
    maxSelect.addEventListener('change', async () => {
      const val = Number(maxSelect.value) || 4;
      await api.setSettings({ maxInstances: val });
      state.settings.maxInstances = val;
      toast(`最多同时运行 ${val} 个实例`);
    });
  }

  // 开游戏后启动器怎么让位
  const lbSelect = $('#launcher-behavior');
  if (lbSelect) {
    lbSelect.addEventListener('change', async () => {
      const val = lbSelect.value;
      await api.setSettings({ launcherOnLaunch: val });
      state.settings.launcherOnLaunch = val;
      toast(
        val === 'hide' ? '开游戏后启动器收进托盘'
          : val === 'keep' ? '开游戏后启动器保持显示'
            : '开游戏后启动器最小化到任务栏'
      );
    });
  }

  // 主题
  const themeSel = $('#theme-mode');
  if (themeSel) {
    themeSel.addEventListener('change', async () => {
      const val = themeSel.value;
      applyTheme(val);
      await api.setSettings({ theme: val });
      state.settings.theme = val;
      toast(
        val === 'time' ? '已按时间自动：6:00–18:00 亮色，其余暗色'
          : val === 'auto' ? '主题已跟随系统'
            : (val === 'dark' ? '已切到黑夜模式' : '已切回亮色')
      );
    });
  }

  // 标题栏一键切换主题：按时间 → 亮色 → 暗色 → 按时间。
  // 只做亮暗两态的话，随手点一下就把它从"按时间"覆盖成固定值，
  // 之后无论几点都不再变，看起来就像自动切换坏了。
  const THEME_CYCLE = ['time', 'light', 'dark'];
  const themeBtn = $('#theme-toggle');
  if (themeBtn) {
    themeBtn.addEventListener('click', async () => {
      const cur = THEME_CYCLE.includes(themeMode) ? themeMode : 'time';
      const next = THEME_CYCLE[(THEME_CYCLE.indexOf(cur) + 1) % THEME_CYCLE.length];
      applyTheme(next);
      await api.setSettings({ theme: next });
      state.settings.theme = next;
      if (themeSel) themeSel.value = next;
      toast(
        next === 'time' ? '已恢复按时间自动（6:00–18:00 亮色）'
          : next === 'dark' ? '已固定为黑夜模式'
            : '已固定为亮色'
      );
    });
  }

  // 代理
  const proxyMode = $('#proxy-mode');
  proxyMode.addEventListener('change', async () => {
    const val = proxyMode.value;
    $('#proxy-row').hidden = val !== 'manual';
    await api.setSettings({ proxyMode: val });
    toast(val === 'manual' ? '填写代理地址后生效' : (val === 'direct' ? '已切换为直连' : '已跟随系统代理'));
  });

  const proxyRules = $('#proxy-rules');
  proxyRules.addEventListener('change', async () => {
    await api.setSettings({ proxyRules: proxyRules.value.trim() });
    toast('代理已保存，对新开的游戏生效');
  });

  // 右键菜单：点别处关掉
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#ctxmenu')) hideCtxMenu();
  });
  document.addEventListener('scroll', hideCtxMenu, true);

  // 打开配置目录
  $('#btn-open-data').addEventListener('click', () => {
    api.openExternal('file:///' + state.meta.userData.replace(/\\/g, '/'));
  });

  // 清理网页缓存（只清 HTTP 缓存，登录态保留）
  const clearCacheBtn = $('#btn-clear-cache');
  if (clearCacheBtn) {
    clearCacheBtn.addEventListener('click', async () => {
      if (clearCacheBtn.disabled) return;
      clearCacheBtn.disabled = true;
      clearCacheBtn.textContent = '清理中…';
      try {
        const res = await api.clearCache();
        await refreshCacheSize();
        const mb = Math.round((res.bytes || 0) / 1048576);
        toast(mb > 0 ? `已清理，当前还剩 ${mb} MB` : '缓存已清空');
      } catch (err) {
        toast('清理失败：' + err.message);
      } finally {
        clearCacheBtn.disabled = false;
        clearCacheBtn.textContent = '清理';
      }
    });
  }

  // 平台弹窗
  $('#btn-add').addEventListener('click', () => openModal(null));
  $('#modal-close').addEventListener('click', closeModal);
  $('#f-cancel').addEventListener('click', closeModal);
  $('#f-save').addEventListener('click', savePlatform);
  $('#f-delete').addEventListener('click', deletePlatform);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  // 快捷键
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
    if (e.key === 'Escape') {
      if (!modal.hidden) closeModal();
      else if (drawer.classList.contains('open')) closeDrawer();
      else if (!$('#ctxmenu').hidden) hideCtxMenu();
    }
  });
}

// ── 启动 ──
async function boot() {
  bindEvents();
  renderKeyList();

  // 平台、设置、运行列表三路 IPC 一起发，省掉一次串行等待
  const [, , running] = await Promise.all([loadPlatforms(), loadSettings(), api.running()]);
  state.running = running || [];
  renderRunning();
  applyRunningState();
  renderStats();

  // 主进程推送运行状态变化（新开 / 关闭 / 静音）
  api.onRunningChanged((data) => {
    state.running = data || [];
    renderRunning();
    applyRunningState();
    renderStats();
  });

  // 运行时长每秒走一格，只改文本，不重建 DOM
  setInterval(() => {
    if (document.hidden || !state.running.length) return;
    const nodes = document.querySelectorAll('.run-time');
    state.running.forEach((r, i) => {
      if (nodes[i]) nodes[i].textContent = fmtClock(Date.now() - r.startedAt);
    });
  }, 1000);
}

boot().catch((err) => {
  console.error(err);
  toast('初始化失败：' + err.message);
});
