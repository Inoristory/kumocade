'use strict';

/**
 * Kumocade 云游戏中心 — 主进程
 *
 * 设计要点（解决网页版云游戏的核心痛点）：
 *  1. before-input-event 接管键盘，屏蔽 Ctrl+W/R/T/N、F5、Alt+← 等浏览器行为
 *  2. 关闭 Chromium 的「遮挡即暂停渲染」，切后台/被遮住也不掉帧、不断流
 *  3. 窗口级全屏替代 HTML 全屏，Esc 不再误退出、任务栏不遮挡
 *  4. 放开 pointerLock / keyboardLock / 麦克风 等权限，FPS 类游戏可锁鼠标
 *  5. 干净 UA + 独立 persistent session，平台不会识别为「不受支持的浏览器」，账号各自保存
 */

const {
  app, BrowserWindow, ipcMain, session, shell,
  Menu, Tray, screen, powerSaveBlocker, nativeTheme, dialog
} = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const { BUILTIN_PLATFORMS } = require('./src/platforms');
const externalModule = require('./src/modules/external');
const webModule = require('./src/modules/web');

// ────────────────────────────────────────────────────────────
// 0. 配置读写（必须在 app ready 之前读，用于决定是否禁用硬件加速）
// ────────────────────────────────────────────────────────────

// 自检模式：独立 userData，避免污染用户正在使用的配置
const TEST_MODES = ['--selftest', '--multitest', '--exttest', '--shot'];
const isTestMode = process.argv.some((a) => TEST_MODES.includes(a));

const APP_DATA = app.getPath('appData');

if (isTestMode) {
  console.log('[boot] argv =', process.argv.map((a) => JSON.stringify(a)).join(' '));
  try {
    app.setPath('userData', path.join(APP_DATA, 'Kumocade-test'));
  } catch (e) {
    console.warn('[test] 切换测试 userData 失败:', e.message);
  }
}

// 改名成 Kumocade 之后 productName 变了，Electron 会把 userData 指到
// %APPDATA%\Kumocade，而老数据还在 %APPDATA%\CloudDeck。这里做一次性搬家：
// 整个目录 rename 过去（跨卷失败则退化成整树复制），再把两个配置文件换成新前缀。
// 搬完就以新目录为准，不再回读旧目录，也不会因为改名丢设置、统计和登录分区。
if (!isTestMode) {
  const legacyDir = path.join(APP_DATA, 'CloudDeck');
  const newDir = path.join(APP_DATA, 'Kumocade');
  try {
    if (!fs.existsSync(newDir) && fs.existsSync(legacyDir)) {
      try {
        fs.renameSync(legacyDir, newDir);
        console.log('[boot] 配置目录已迁移: CloudDeck → Kumocade');
      } catch (e) {
        fs.cpSync(legacyDir, newDir, { recursive: true });
        console.log('[boot] 配置目录已复制迁移: CloudDeck → Kumocade');
      }
    }
    const renamePairs = [
      ['clouddeck.config.json', 'kumocade.config.json'],
      ['clouddeck.window.json', 'kumocade.window.json']
    ];
    for (const [oldName, newName] of renamePairs) {
      const oldPath = path.join(newDir, oldName);
      const newPath = path.join(newDir, newName);
      if (fs.existsSync(oldPath) && !fs.existsSync(newPath)) fs.renameSync(oldPath, newPath);
    }
  } catch (e) {
    console.warn('[boot] 配置目录迁移失败:', e.message);
  }
}

const USER_DIR = app.getPath('userData');
const CONFIG_PATH = path.join(USER_DIR, 'kumocade.config.json');
const WINDOW_STATE_PATH = path.join(USER_DIR, 'kumocade.window.json');
const LOG_PATH = path.join(USER_DIR, 'crash.log');
const PARTITIONS_DIR = path.join(USER_DIR, 'Partitions');

// ────────────────────────────────────────────────────────────
// 0.1 崩溃日志与兜底
//
// 之前主进程任何一个未捕获异常都会让整个应用直接消失，用户看到的就是
// 「点了图标没反应」。这里把所有异常落盘到 crash.log（只留最近 200 条），
// 保持进程存活，至少让用户能把窗口关掉重开。
// ────────────────────────────────────────────────────────────

let logWrites = 0;

/**
 * 追加写日志，只保留最近 200 条。
 * 以前每条都整文件读 + 整文件写，一旦某个事件反复报错陷入循环，
 * 每次都是上百 KB 的同步 IO，会把主进程拖住。
 */
function logLine(tag, text) {
  try {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
    const body = String(text == null ? '' : text).replace(/\s+/g, ' ').slice(0, 600);
    fs.mkdirSync(USER_DIR, { recursive: true });
    fs.appendFileSync(LOG_PATH, '[' + stamp + '] [' + tag + '] ' + body + '\n', 'utf8');
    // 首次写和之后每 40 条各压一次体积
    logWrites += 1;
    if (logWrites === 1 || logWrites % 40 === 0) trimLog();
  } catch (e) {
    // 日志自己失败也不能把主流程带崩
  }
}

function trimLog() {
  try {
    const lines = fs.readFileSync(LOG_PATH, 'utf8').split('\n').filter(Boolean);
    if (lines.length > 200) {
      fs.writeFileSync(LOG_PATH, lines.slice(-200).join('\n') + '\n', 'utf8');
    }
  } catch (e) {}
}

function errText(err) {
  if (!err) return 'unknown';
  if (err.stack) return String(err.stack).split('\n').slice(0, 5).join(' | ');
  return String(err);
}

process.on('uncaughtException', (err) => {
  logLine('uncaught', errText(err));
  console.error('[uncaught]', err);
});

process.on('unhandledRejection', (reason) => {
  logLine('rejection', errText(reason));
  console.warn('[unhandledRejection]', reason);
});

const DEFAULT_SETTINGS = {
  // 常用
  autoFullscreen: true,     // 启动游戏即全屏
  fullscreenYield: true,    // 全屏时切到别的应用，自动退出全屏让位（切回来再恢复）
  preventSleep: true,       // 游戏时阻止息屏
  allowDevTools: true,      // 允许 F12
  muteInactive: true,       // 多开时：非当前窗口自动静音
  closeToTray: true,        // 有游戏在运行时，关掉启动器只收进托盘
  performanceMode: 'balanced', // saver 省电 / balanced 均衡 / quality 画质
  maxInstances: 4,          // 同时运行的实例上限
  launcherOnLaunch: 'minimize', // 开游戏后启动器：hide 收进托盘 / minimize 最小化 / keep 不动
  theme: 'time',           // light 亮色 / dark 暗色 / auto 跟随系统 / time 按时间（6:00–18:00 亮）
  // 高级
  hardwareAcceleration: true,
  publicInterfaceOnly: true,// WebRTC 只用公网网卡
  proxyMode: 'direct',      // direct 直连 / system 跟随系统 / manual 手动
  proxyRules: '',
  customUA: ''
};

/**
 * 把旧版配置迁移到当前结构。
 * 早期版本用 frameRate + dropBackgroundFps 两个字段控制性能，现已合并为 performanceMode；
 * 屏蔽浏览器快捷键、严格模式、窗口置顶三个开关已移除（前两个固定开启，置顶交给 HUD）。
 */
function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const s = Object.assign({}, DEFAULT_SETTINGS, src);

  if (!('performanceMode' in src)) {
    const fps = Number(src.frameRate) || 0;
    const drop = src.dropBackgroundFps !== false;
    if (fps === 30) s.performanceMode = 'saver';
    else if (!drop) s.performanceMode = 'quality';
    else s.performanceMode = 'balanced';
  }
  if (!['saver', 'balanced', 'quality'].includes(s.performanceMode)) {
    s.performanceMode = 'balanced';
  }

  const max = Number(s.maxInstances) || 4;
  s.maxInstances = Math.min(8, Math.max(1, max));

  if (!['hide', 'minimize', 'keep'].includes(s.launcherOnLaunch)) {
    s.launcherOnLaunch = 'minimize';
  }

  if (!['light', 'dark', 'auto', 'time'].includes(s.theme)) {
    s.theme = 'time';
  }

  s.fullscreenYield = s.fullscreenYield !== false;

  // 窗口置顶已下线，旧配置里的残留字段直接丢掉
  delete s.alwaysOnTop;

  delete s.blockBrowserKeys;
  delete s.strictKeys;
  delete s.frameRate;
  delete s.dropBackgroundFps;
  return s;
}

/** 性能模式 → 具体帧率 */
function perfProfile() {
  const mode = config.settings.performanceMode || 'balanced';
  if (mode === 'saver') return { maxFps: 30, idleFps: 15 };
  if (mode === 'quality') return { maxFps: 0, idleFps: 0 };
  return { maxFps: 0, idleFps: 15 };
}

function readJSON(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    console.warn('[config] 读取失败，使用默认值:', file, e.message);
    return fallback;
  }
}

function writeJSON(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch (e) {
    console.warn('[config] 写入失败:', file, e.message);
  }
}

let config = readJSON(CONFIG_PATH, {});
config.settings = normalizeSettings(config.settings);
config.customPlatforms = Array.isArray(config.customPlatforms) ? config.customPlatforms : [];
config.stats = config.stats && typeof config.stats === 'object' ? config.stats : {};
// 外部客户端探测到的安装路径（platformId -> exe 绝对路径），避免每次启动都扫注册表
config.externalPaths = config.externalPaths && typeof config.externalPaths === 'object'
  ? config.externalPaths
  : {};

function saveConfig() {
  writeJSON(CONFIG_PATH, config);
}

// ────────────────────────────────────────────────────────────
// 0.2 分区缓存回收
//
// 删掉平台后它的 persist 分区会一直躺在 userData/Partitions 里，
// 每个分区几十 MB。自检 / 调试页留下的临时分区同理。
// 启动时扫一遍，只留还活着的平台。
// ────────────────────────────────────────────────────────────

function dirSize(dir) {
  let total = 0;
  let budget = 20000; // 兜底，避免异常大的目录把启动拖住
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (budget-- <= 0) break;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) total += dirSize(p);
      else {
        try { total += fs.statSync(p).size; } catch (e) {}
      }
    }
  } catch (e) {}
  return total;
}

function partitionNames() {
  try {
    if (!fs.existsSync(PARTITIONS_DIR)) return [];
    return fs.readdirSync(PARTITIONS_DIR).filter((n) => n.startsWith('cp-'));
  } catch (e) {
    return [];
  }
}

/** 分区名 cp-ys / cp-ys-2 → 是否还对应一个存在的平台 */
function partitionIsAlive(name, alive) {
  const rest = name.slice(3);
  if (alive.has(rest)) return true;
  const m = /^(.+)-(\d+)$/.exec(rest);
  return !!(m && alive.has(m[1]));
}

function pruneOrphanPartitions() {
  try {
    const names = partitionNames();
    if (!names.length) return;
    // 集合里放裸 id（ys / sr / custom-xxx），partitionIsAlive 内部会剥掉 cp- 前缀再比
    const alive = new Set(allPlatforms().map((p) => p.id));
    // 平台列表异常为空时一律不删，宁可留着缓存也不能误伤登录态
    if (!alive.size) {
      logLine('prune-skip', '平台列表为空，跳过清理');
      return;
    }
    let removed = 0;

    for (const name of names) {
      const rest = name.slice(3);
      const isTest = rest === 'debug' || rest.startsWith('selftest') || rest.startsWith('mt-');
      if (!isTest && partitionIsAlive(name, alive)) continue;
      try {
        fs.rmSync(path.join(PARTITIONS_DIR, name), { recursive: true, force: true });
        removed++;
        logLine('prune', '删除分区 ' + name);
      } catch (e) {
        // 目录被占用就跳过，下次启动再试
      }
    }

    if (removed) logLine('prune', '共清理失效分区 ' + removed + ' 个');
  } catch (e) {
    logLine('prune-fail', e.message);
  }
}

// ────────────────────────────────────────────────────────────
// 1. Chromium 命令行开关（必须早于 app ready）
// ────────────────────────────────────────────────────────────

if (config.settings.hardwareAcceleration === false) {
  app.disableHardwareAcceleration();
}

// 关键：禁用「窗口被遮挡时停止渲染」。云游戏在浏览器里切后台掉帧、断流，根因就在这里。
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// 串流音视频无需用户手势即可播放
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// GPU / 视频解码
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,PlatformHEVCDecoderSupport');

// WebRTC：允许全部候选地址，降低连不上/高延迟概率
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'default');

// 关闭 Windows 上的「GPU 进程高优先级抢占」导致的音频卡顿（保守选项，可注释）
// app.commandLine.appendSwitch('disable-gpu-process-crash-limit');

// 「跟随系统」必须交给 system，否则 prefers-color-scheme 会被钉死成单一值，
// 该选项就永远不生效。time 模式没有系统信号可用，启动时按当前时段取一次，
// 之后由渲染进程每分钟自行更新视觉。
function initialThemeSource() {
  const t = (config.settings && config.settings.theme) || 'time';
  if (t === 'light' || t === 'dark') return t;
  if (t === 'auto') return 'system';
  const h = new Date().getHours();
  return (h >= 6 && h < 18) ? 'light' : 'dark';
}
nativeTheme.themeSource = initialThemeSource();
app.setAppUserModelId('com.kumocade.launcher');

// ────────────────────────────────────────────────────────────
// 2. UA
// ────────────────────────────────────────────────────────────

const CHROME_MAJOR = (process.versions.chrome || '130.0.0.0').split('.')[0];
const AUTO_UA =
  `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ` +
  `(KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;

function currentUA() {
  const custom = (config.settings.customUA || '').trim();
  return custom || AUTO_UA;
}

// ────────────────────────────────────────────────────────────
// 3. 平台数据
// ────────────────────────────────────────────────────────────

function allPlatforms() {
  return BUILTIN_PLATFORMS.concat(config.customPlatforms || []);
}

/** 颜色值白名单，避免配置里的脏数据被注入到页面样式 */
function safeColor(value, fallback) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value.trim())
    ? value.trim()
    : fallback;
}

function findPlatform(id) {
  return allPlatforms().find((p) => p.id === id) || null;
}

/** 给渲染进程用的数据：附带统计信息 */
function platformsForRenderer() {
  return allPlatforms().map((p) => {
    const st = config.stats[p.id] || {};
    return Object.assign({}, p, {
      custom: !BUILTIN_PLATFORMS.some((b) => b.id === p.id),
      lastPlayed: st.lastPlayed || 0,
      playSeconds: st.playSeconds || 0
    });
  });
}

function markPlayed(id) {
  const st = config.stats[id] || { lastPlayed: 0, playSeconds: 0 };
  st.lastPlayed = Date.now();
  config.stats[id] = st;
  saveConfig();
}

function addPlaySeconds(id, seconds) {
  if (!seconds || seconds < 1) return;
  const st = config.stats[id] || { lastPlayed: 0, playSeconds: 0 };
  st.playSeconds = (st.playSeconds || 0) + Math.round(seconds);
  config.stats[id] = st;
  saveConfig();
}

// ────────────────────────────────────────────────────────────
// 4. 会话加固（权限 / UA / 存储）
// ────────────────────────────────────────────────────────────

// 云游戏真正需要的权限：串流的音视频、鼠标锁定、键盘锁定、全屏、剪贴板
const ALLOWED_PERMISSIONS = new Set([
  'media',            // 麦克风/摄像头（部分云游戏支持语音）
  'audioCapture',
  'videoCapture',
  'pointerLock',      // 鼠标锁定，FPS/动作类必需
  'fullscreen',
  'keyboardLock',     // Keyboard Lock API，全屏时捕获 Esc 等按键
  'clipboard-read',
  'clipboard-sanitized-write',
  'display-capture',
  'notifications',
  'midi',
  'midiSysex',
  'window-management',
  'idle-detection',
  'speaker-selection'
]);

const hardenedSessions = new Set();

function hardenSession(ses) {
  if (hardenedSessions.has(ses)) return;
  hardenedSessions.add(ses);

  ses.setUserAgent(currentUA());
  ses.setSpellCheckerEnabled(false);

  // 全部放行页面发起的权限申请（云游戏场景下无隐私风险面，均为串流所需）
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission) || permission === 'unknown');
  });

  ses.setPermissionCheckHandler((wc, permission) => {
    return ALLOWED_PERMISSIONS.has(permission) || permission === 'unknown';
  });

  applyNetworkPolicy(ses);
}

/**
 * 网络侧策略：WebRTC 选路 + 代理
 * 云游戏走 WebRTC 传输，机器上只要装了 VMware / Docker / VPN / 迅游一类软件，
 * 就会多出一堆虚拟网卡，ICE 会拿它们去收集候选，结果是连得慢、甚至一直
 * 卡在"正在连接"。限定只用公网网卡能明显改善首连成功率。
 */
function applyNetworkPolicy(ses) {
  const mode = config.settings.proxyMode || 'direct';
  try {
    if (mode === 'direct') {
      ses.setProxy({ mode: 'direct' });
    } else if (mode === 'manual') {
      const rules = String(config.settings.proxyRules || '').trim();
      if (rules) ses.setProxy({ proxyRules: rules, proxyBypassRules: '<local>' });
      else ses.setProxy({ mode: 'system' });
    } else {
      ses.setProxy({ mode: 'system' });
    }
  } catch (e) {
    console.warn('[proxy] 设置失败:', e.message);
  }
}

/** WebRTC 选路挂在 webContents 上（session 层没有这个 API） */
function applyWebRTC(wc) {
  if (!wc || wc.isDestroyed()) return;
  try {
    wc.setWebRTCIPHandlingPolicy(
      config.settings.publicInterfaceOnly ? 'default_public_interface_only' : 'default'
    );
  } catch (e) {
    console.warn('[webrtc] 策略设置失败:', e.message);
  }
}

/** 给某个实例套用帧率：失焦时压低，回焦恢复 */
function setWinFrameRate(win, focused) {
  if (!win || win.isDestroyed()) return;
  const { maxFps, idleFps } = perfProfile();
  let fps = maxFps;
  if (!focused && idleFps > 0) {
    fps = maxFps > 0 ? Math.min(maxFps, idleFps) : idleFps;
  }
  try { win.webContents.setFrameRate(fps); } catch (e) {}
}

// ────────────────────────────────────────────────────────────
// 4.1 光标裁剪：多显示器下把鼠标锁在游戏窗口内
//
// Windows 的「窗口全屏」不会捕获光标，副屏用户左右一划鼠标就飘到另一块屏，
// 游戏窗口跟着失焦。Electron 没有对应 API，只能走 Win32 的 ClipCursor。
// 用一个常驻 PowerShell 承载 P/Invoke：冷启动约 1.7s（含 C# 编译），
// 之后每次命令往返约 19ms，只在真正需要锁的时候才唤醒。
// ────────────────────────────────────────────────────────────

const CURSOR_SCRIPT = `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class KcCursor {
    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool ClipCursor(ref RECT rect);
    [DllImport("user32.dll")] public static extern bool ClipCursor(IntPtr zero);
}
'@
[Console]::Out.WriteLine('ready')
while ($true) {
  $line = [Console]::ReadLine()
  if ($null -eq $line) { [KcCursor]::ClipCursor([IntPtr]::Zero) | Out-Null; break }
  $line = $line.Trim()
  if ($line -eq 'release') { [KcCursor]::ClipCursor([IntPtr]::Zero) | Out-Null }
  elseif ($line.StartsWith('clip ')) {
    $h = [IntPtr]::new([long]$line.Substring(5))
    $r = New-Object KcCursor+RECT
    # 页面刚触发时窗口可能还没完成全屏布局，矩形是空的。
    # 空矩形交给 ClipCursor 会把光标锁死在一个点上，所以宁可重试也不要照单全收。
    for ($i = 0; $i -lt 6; $i++) {
      if ([KcCursor]::GetWindowRect($h, [ref]$r)) {
        if (($r.Right - $r.Left) -gt 0 -and ($r.Bottom - $r.Top) -gt 0) {
          [KcCursor]::ClipCursor([ref]$r) | Out-Null
          break
        }
      }
      Start-Sleep -Milliseconds 120
    }
  }
}
`;

let cursorProc = null;
let cursorReady = false;
let cursorPending = null;
// 当前被锁定的窗口句柄：用来去重，也用来判断退出时是否真的需要兜底释放
let cursorLockedHwnd = null;

function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length === 8 ? buf.readBigUInt64LE(0).toString() : String(buf.readUInt32LE(0));
}

function ensureCursorProc() {
  if (cursorProc) return;
  try {
    const encoded = Buffer.from(CURSOR_SCRIPT, 'utf16le').toString('base64');
    cursorProc = spawn('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    cursorProc.stdout.on('data', (chunk) => {
      if (cursorReady || !String(chunk).includes('ready')) return;
      cursorReady = true;
      const fn = cursorPending;
      cursorPending = null;
      if (fn) fn();
    });
    const reset = () => { cursorProc = null; cursorReady = false; cursorPending = null; };
    cursorProc.on('exit', reset);
    cursorProc.on('error', reset);
    cursorProc.stdin.on('error', () => {});
    // 兜底：ready 行没读到也别一直压着命令
    setTimeout(() => {
      if (cursorReady) return;
      cursorReady = true;
      const fn = cursorPending;
      cursorPending = null;
      if (fn) fn();
    }, 4000);
  } catch (e) {
    logLine('cursor', '启动光标裁剪进程失败: ' + e.message);
  }
}

function sendCursor(line) {
  const run = () => {
    try { if (cursorProc) cursorProc.stdin.write(line + '\n'); } catch (e) {}
  };
  ensureCursorProc();
  if (cursorReady) run();
  else cursorPending = run;
}

function clipCursorTo(win, force) {
  if (process.platform !== 'win32' || !win || win.isDestroyed()) return;
  try {
    const h = hwndOf(win);
    // 已经锁在这个窗口上就不必再发一遍（enter-full-screen 和 focus 会接连触发）。
    // 但 Pointer Lock 进出时 Chromium 会把裁剪清掉，那种情况必须强制重发。
    if (!force && cursorLockedHwnd === h) return;
    cursorLockedHwnd = h;
    logLine('cursor', 'clip ' + h + (force ? ' (force)' : ''));
    sendCursor('clip ' + h);
  } catch (e) {
    logLine('cursor', 'clip 失败: ' + e.message);
  }
}

function releaseCursorClip() {
  if (process.platform !== 'win32') return;
  if (cursorLockedHwnd === null) return;
  cursorLockedHwnd = null;
  // 进程已经没了但剪裁还挂着（比如它自己崩了），只能当场补一刀
  if (!cursorProc) { releaseCursorSync(); return; }
  sendCursor('release');
}

// 同步兜底释放：ClipCursor 是桌面级状态，进程被强杀时系统不会替我们复位
function releaseCursorSync() {
  if (process.platform !== 'win32') return;
  try {
    execFileSync('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;public class KcRel{[DllImport("user32.dll")]public static extern bool ClipCursor(IntPtr r);}\';[KcRel]::ClipCursor([IntPtr]::Zero)|Out-Null'
    ], { timeout: 4000, windowsHide: true, stdio: 'ignore' });
  } catch (e) {
    logLine('cursor', '同步释放光标失败: ' + e.message);
  }
}

function stopCursorProc() {
  const proc = cursorProc;
  // 只要进程还活着就兜底释放一次：它可能存在过、发过 release，但没被真正执行
  const needRelease = cursorLockedHwnd !== null || !!proc;
  logLine('cursor', 'stop needRelease=' + needRelease + ' hasProc=' + !!proc + ' locked=' + cursorLockedHwnd);
  cursorProc = null;
  cursorReady = false;
  cursorPending = null;
  cursorLockedHwnd = null;
  if (proc) {
    // 先塞一条 release 进管道，再收进程
    try { proc.stdin.write('release\n'); } catch (e) {}
    try { proc.kill(); } catch (e) {}
  }
  // kill 是 TerminateProcess，脚本里那行 release 根本来不及跑，必须同步补释放
  if (needRelease) releaseCursorSync();
}

// ────────────────────────────────────────────────────────────
// 5. 输入网关：键盘 / 鼠标
// ────────────────────────────────────────────────────────────

const BLOCKED_CTRL_KEYS = new Set([
  'w', 'r', 't', 'n', 'p', 'f', 'j', 'u', 'g', 'o', 's',
  'l', 'd', 'h', 'tab', '+', '-', '0', '='
]);

// 不带修饰键也要拦下来的功能键，用于热路径快速放行
const GUARDED_BARE_KEYS = new Set(['f11', 'f12', 'f5', 'f3', 'f7']);

/**
 * 给一个 webContents 装上输入网关
 * @param {Electron.WebContents} wc
 * @param {BrowserWindow} win
 * @param {{isHud?: boolean}} opts
 */
// 指针锁定下的 ESC 要点两下才进菜单：第一下被浏览器拿去退锁，按键本身不会
// 转发给页面。这里先自己把锁放掉，再用可信按键事件把这次 ESC 补发回页面，
// 客户端就会当作一次正常输入处理，一下就能开菜单。
function replayEsc(wc, win) {
  const send = () => {
    if (!wc || wc.isDestroyed()) return;
    try {
      wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
      wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
      logLine('cursor', 'esc replay');
    } catch (e) {
      logLine('cursor', 'esc replay failed ' + e.message);
    }
  };
  wc.executeJavaScript('!!document.pointerLockElement', true).then((locked) => {
    logLine('cursor', 'esc locked=' + locked);
    if (locked) {
      wc.executeJavaScript('document.exitPointerLock()', true).catch(() => {});
      // 等退锁落地再补发，顺序反了页面照样漏掉这一下
      setTimeout(send, 50);
    } else {
      send();
    }
  }).catch(() => send());
}

function attachKeyboardShield(wc, win, opts = {}) {
  // 补发的 ESC 会被这个监听再捕获一次，用它放行，避免无限循环
  let escReplay = false;
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;

    const lower = String(input.key || '').toLowerCase();
    const ctrl = input.control || input.meta;
    const shift = input.shift;
    const alt = input.alt;

    // 指针锁定下的 ESC，第一次只会被浏览器拿去退锁，按键本身不会转发给页面，
    // 于是要点两下才进得了游戏菜单。这里截下来：自己退锁，再把这次 ESC 补发
    // 回去，浏览器认它是可信按键，一次就能直达菜单。关掉开关则保持原生两次。
    if (lower === 'escape' && !ctrl && !alt && !shift && opts.escDirectMenu !== false) {
      logLine('cursor', 'esc seen type=' + input.type);
      if (escReplay) {
        escReplay = false;
        return;
      }
      event.preventDefault();
      escReplay = true;
      // 补发本身也会进这个监听，靠 escReplay 放行；万一补发没触发，400ms 后清掉
      setTimeout(() => { escReplay = false; }, 400);
      replayEsc(wc, win);
      return;
    }

    // 热路径：没有修饰键，也不是功能键 / 浏览器键 —— 游戏里的 WASD、技能键
    // 全都走这一句直接放行，不必再往下过十几个分支
    if (!ctrl && !alt && !shift && !GUARDED_BARE_KEYS.has(lower) && lower.indexOf('browser') !== 0) {
      return;
    }

    // ── 客户端自有快捷键：最高优先级，永远由我们处理 ──
    if (ctrl && shift && lower === 'tab') {
      event.preventDefault();
      wc.send('cp:hud-ping', { reason: 'hotkey' });
      return;
    }

    // 重新聚焦画面 —— 解决中文输入法吃掉 WASD 的问题
    if (ctrl && shift && lower === 'b') {
      event.preventDefault();
      refocusPage(wc);
      wc.send('cp:toast', { text: '已释放输入焦点（输入法不再拦截按键）' });
      return;
    }

    // 强制刷新
    if (ctrl && shift && lower === 'r') {
      event.preventDefault();
      wc.reload();
      return;
    }

    // 返回启动器
    if (ctrl && shift && lower === 'q') {
      event.preventDefault();
      closeGameWindow(win);
      return;
    }

    // 关窗口：Alt+F4 由我们自己处理，避免被页面或系统菜单吞掉
    if (alt && lower === 'f4') {
      event.preventDefault();
      closeGameWindow(win);
      return;
    }

    // 强制退出：页面卡死、连 beforeunload 都过不去时的兜底
    if (ctrl && alt && lower === 'q') {
      event.preventDefault();
      if (!win.isDestroyed()) win.destroy();
      return;
    }

    // 全屏切换：由窗口接管，不触发 HTML 全屏
    if (lower === 'f11') {
      event.preventDefault();
      win.setFullScreen(!win.isFullScreen());
      return;
    }

    // 开发者工具（排查黑屏 / 串流失败）
    if (lower === 'f12' || (ctrl && shift && lower === 'i')) {
      event.preventDefault();
      if (config.settings.allowDevTools) wc.toggleDevTools();
      return;
    }

    // ── 屏蔽 Chromium / Electron 的浏览器级行为 ──
    // 这一层是 Kumocade 存在的理由，不再提供关闭开关
    if (ctrl && !alt && BLOCKED_CTRL_KEYS.has(lower)) {
      event.preventDefault();
      return;
    }

    if (ctrl && shift && ['i', 'j', 'c'].includes(lower)) {
      event.preventDefault();
      return;
    }

    if (lower === 'f5' || lower === 'f3' || lower === 'f7') {
      event.preventDefault();
      return;
    }

    if (alt && (lower === 'left' || lower === 'right' || lower === 'home')) {
      event.preventDefault();
      return;
    }

    if (lower === 'browserback' || lower === 'browserforward' || lower === 'browserrefresh') {
      event.preventDefault();
      return;
    }
  });
}

/** 让页面主动释放输入焦点，绕过输入法 */
function refocusPage(wc) {
  const code = `
    (function () {
      try {
        if (document.activeElement && document.activeElement !== document.body) {
          document.activeElement.blur();
        }
        document.body.setAttribute('tabindex', '-1');
        document.body.focus({ preventScroll: true });
        window.focus();
      } catch (e) {}
    })();
  `;
  wc.executeJavaScript(code, true).catch(() => {});
}

// ────────────────────────────────────────────────────────────
// 6. 启动器窗口
// ────────────────────────────────────────────────────────────

let launcher = null;
const gameWindows = new Map(); // id -> 实例 { kind:'web'|'external', win, proc, platform, startedAt }

/** 校验记住的窗口坐标是否仍在某块屏幕内（拔掉副屏后不会跑到看不见的地方） */
function safePosition(saved) {
  if (typeof saved.x !== 'number' || typeof saved.y !== 'number') return {};
  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const b = d.workArea;
    return (
      saved.x + 240 > b.x && saved.x < b.x + b.width - 240 &&
      saved.y + 120 > b.y && saved.y < b.y + b.height - 120
    );
  });
  return visible ? { x: saved.x, y: saved.y } : {};
}

/** 窗口首帧底色跟着主题走，避免暗色模式启动时闪一下白 */
function launcherBgColor() {
  const t = (config.settings && config.settings.theme) || 'time';
  let dark;
  if (t === 'dark') dark = true;
  else if (t === 'light') dark = false;
  else if (t === 'auto') dark = nativeTheme.shouldUseDarkColors;
  else {
    const h = new Date().getHours();
    dark = !(h >= 6 && h < 18);
  }
  return dark ? '#121514' : '#f4f0e4';
}

function createLauncher() {
  const saved = readJSON(WINDOW_STATE_PATH, {});
  const display = screen.getPrimaryDisplay();
  const { width: sw, height: sh } = display.workAreaSize;

  const width = Math.min(saved.width || 1200, sw);
  const height = Math.min(saved.height || 780, sh);

  launcher = new BrowserWindow(Object.assign({}, safePosition(saved), {
    width,
    height,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    show: false,
    backgroundColor: launcherBgColor(),
    title: 'Kumocade · 云游戏中心',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  }));

  launcher.loadFile(path.join(__dirname, 'src', 'index.html'));

  // 启动器收进托盘后不需要全速渲染卡片动画与统计刷新
  launcher.on('hide', () => {
    try { launcher.webContents.setBackgroundThrottling(true); } catch (e) {}
  });
  launcher.on('show', () => {
    try { launcher.webContents.setBackgroundThrottling(false); } catch (e) {}
  });

  launcher.once('ready-to-show', () => {
    launcher.show();
    bringLauncherToFront();
    if (process.argv.includes('--dev')) launcher.webContents.openDevTools({ mode: 'detach' });

    // ── 开发辅助：多开自检 ──
    if (process.argv.includes('--multitest')) {
      setTimeout(() => {
        require('./scripts/multitest')({
          app,
          launchPlatform,
          gameWindows,
          showLauncher,
          getLauncher: () => launcher,
          getSettings: () => config.settings
        }).catch((err) => {
          console.error('[multitest] 异常:', err);
          app.quit();
        });
      }, 400);
      return;
    }

    // ── 开发辅助：外部客户端模块自检 ──
    if (process.argv.includes('--exttest')) {
      setTimeout(() => {
        require('./scripts/exttest')({
          app,
          launchPlatform,
          gameWindows,
          runningSnapshot,
          shutdownSession,
          getPlatforms: allPlatforms,
          getLauncher: () => launcher
        }).catch((err) => {
          console.error('[exttest] 异常:', err);
          app.quit();
        });
      }, 500);
      return;
    }

    // ── 开发辅助：输入网关自检 ──
    if (process.argv.includes('--selftest')) {
      setTimeout(() => {
        require('./scripts/selftest')({ app, launchPlatform, gameWindows }).catch((err) => {
          console.error('[selftest] 异常:', err);
          app.quit();
        });
      }, 400);
      return;
    }

    // ── 开发辅助：--shot=<path> 截图；--open=<id|url> 打开平台后再截图 ──
    const shotArg = process.argv.find((a) => a.startsWith('--shot='));
    if (shotArg) {
      const out = shotArg.slice('--shot='.length);
      const openArg = process.argv.find((a) => a.startsWith('--open='));
      setTimeout(async () => {
        try {
          if (openArg) {
            const target = openArg.slice('--open='.length);
            const platform = /^(https?|file):\/\//i.test(target)
              ? { id: 'debug', name: '调试页面', url: target, accent: '#4d7cfe', accent2: '#9d6bff' }
              : target;
            launchPlatform(platform);
            await new Promise((r) => setTimeout(r, 9000));
            const st = [...gameWindows.values()].pop();
            if (st && st.win && !st.win.isDestroyed()) {
              if (process.argv.includes('--windowed')) {
                st.win.setFullScreen(false);
                await new Promise((r) => setTimeout(r, 1400));
              }
              // --focus 强制把窗口提到前台，测试全屏裁剪时保证 isFocused() 为真
              if (process.argv.includes('--focus') && !st.win.isDestroyed()) {
                st.win.moveTop();
                st.win.focus();
                await new Promise((r) => setTimeout(r, 300));
              }
              // 唤醒 HUD 后再截图，便于调试；--no-hud-ping 用于测试热区行为
              if (!process.argv.includes('--no-hud-ping')) {
                st.win.webContents.send('cp:hud-ping', {});
                st.win.webContents.send('cp:toast', { text: '截图模式 · 控制条已唤醒' });
              }
              // --pointer=x,y 把虚拟指针挪到指定位置，用来验证顶部热区命中范围
              const ptrArg = process.argv.find((a) => a.startsWith('--pointer='));
              if (ptrArg) {
                const [mx, my] = ptrArg.slice('--pointer='.length).split(',').map(Number);
                st.win.webContents.sendInputEvent({ type: 'mouseMove', x: mx, y: my });
              }
              // --click=x,y 注入一次真实鼠标左键点击（脚本 click() 不满足指针锁定的手势要求）
              const clickArg = process.argv.find((a) => a.startsWith('--click='));
              if (clickArg) {
                const [cx, cy] = clickArg.slice('--click='.length).split(',').map(Number);
                st.win.webContents.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
                st.win.webContents.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: 1 });
                st.win.webContents.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: 1 });
              }
              // --cdp-click=x,y 或 --cdp-click=<元素id>：通过调试协议注入一次真实点击。
              // sendInputEvent 的脚本点击不满足指针锁定的手势要求，CDP 的输入算可信事件。
              const cdpArg = process.argv.find((a) => a.startsWith('--cdp-click='));
              if (cdpArg) {
                const spec = cdpArg.slice('--cdp-click='.length);
                let point = null;
                if (spec.includes(',')) {
                  const [cx, cy] = spec.split(',').map(Number);
                  if (Number.isFinite(cx) && Number.isFinite(cy)) point = { x: cx, y: cy };
                } else {
                  // 按元素 id 取中心点，省得手算坐标偏掉
                  point = await st.win.webContents.executeJavaScript(
                    `(() => { const b = document.getElementById(${JSON.stringify(spec)}); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`
                  ).catch(() => null);
                }
                if (point) {
                  const dbg = st.win.webContents.debugger;
                  try {
                    if (!dbg.isAttached()) dbg.attach('1.3');
                    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
                    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
                    if (dbg.isAttached()) dbg.detach();
                  } catch (e) {
                    try { if (dbg.isAttached()) dbg.detach(); } catch (err) {}
                  }
                }
              }
              // --shot-js 在截图前跑一段页面脚本，用来触发页面内交互（全屏、指针锁定等）
              const pageJs = process.argv.find((a) => a.startsWith('--shot-js='));
              if (pageJs) {
                await st.win.webContents.executeJavaScript(pageJs.slice('--shot-js='.length)).catch(() => {});
              }
              // --cdp-esc 注入一次 ESC，走 sendInputEvent 才能进 before-input-event
              if (process.argv.includes('--cdp-esc')) {
                st.win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
                st.win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
              }

              const ptrWaitArg = process.argv.find((a) => a.startsWith('--pointer-wait='));
              const ptrWait = ptrWaitArg ? (Number(ptrWaitArg.slice('--pointer-wait='.length)) || 900) : 900;
              await new Promise((r) => setTimeout(r, ptrWait));

              // --blur-test 强制主窗口失焦，模拟 Alt+Tab 造成的切走
              if (process.argv.includes('--blur-test')) {
                st.win.blur();
                await new Promise((r) => setTimeout(r, 900));
              }
              const img = await st.win.webContents.capturePage();
              fs.writeFileSync(out, img.toPNG());
            }
          } else {
            const jsArg = process.argv.find((a) => a.startsWith('--shot-js='));
            if (jsArg) {
              await launcher.webContents.executeJavaScript(jsArg.slice('--shot-js='.length)).catch(() => {});
              const waitArg = process.argv.find((a) => a.startsWith('--shot-wait='));
              const wait = waitArg ? (Number(waitArg.slice('--shot-wait='.length)) || 700) : 700;
              await new Promise((r) => setTimeout(r, wait));
            }
            const img = await launcher.webContents.capturePage();
            fs.writeFileSync(out, img.toPNG());
          }
          console.log('[shot] saved:', out);
        } catch (e) {
          console.error('[shot] failed:', e);
        }
        app.quit();
      }, 2800);
    }
  });

  launcher.on('close', (e) => {
    if (!launcher.isMaximized() && !launcher.isFullScreen()) {
      const b = launcher.getBounds();
      writeJSON(WINDOW_STATE_PATH, b);
    }

    // 还有游戏在串流时，点 X 只收进托盘，别把正在玩的一起带走
    if (!isQuitting && config.settings.closeToTray && gameWindows.size > 0) {
      e.preventDefault();
      launcher.hide();
      try {
        if (tray && !tray.isDestroyed()) {
          tray.displayBalloon({
            title: 'Kumocade 仍在后台运行',
            content: `${gameWindows.size} 个云游戏没有中断，点击托盘图标可以回到启动器。`
          });
        }
      } catch (err) { /* 部分系统不支持气泡，忽略 */ }
    }
  });

  launcher.on('closed', () => {
    launcher = null;
  });

  // 启动器内禁止导航到外部
  launcher.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  return launcher;
}

// ────────────────────────────────────────────────────────────
// 7. 托盘：启动器收起来之后的常驻入口
// ────────────────────────────────────────────────────────────

let tray = null;
let isQuitting = false;

function showLauncher() {
  if (!launcher || launcher.isDestroyed()) {
    createLauncher();
    return;
  }
  if (launcher.isMinimized()) launcher.restore();
  launcher.show();
  bringLauncherToFront();
}

/**
 * 把启动器弄到用户眼前。
 * 全程不碰 z-order：不置顶、不 moveTop、不闪任务栏，只做恢复 + 显示。
 * 窗口该在哪个层级，完全交给 Windows 自己排。
 */
function bringLauncherToFront() {
  if (!launcher || launcher.isDestroyed()) return;
  try {
    if (launcher.isMinimized()) launcher.restore();
    launcher.show();
  } catch (e) {}
}

function createTray() {
  try {
    const { nativeImage } = require('electron');
    let img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon-32.png'));
    if (img.isEmpty()) img = nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png'));
    tray = new Tray(img);
  } catch (e) {
    console.warn('[tray] 创建失败:', e.message);
    return;
  }

  tray.setToolTip('Kumocade · 云游戏中心');
  tray.on('click', showLauncher);
  tray.on('double-click', showLauncher);
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray || tray.isDestroyed()) return;

  const running = runningSnapshot();
  const items = [{ label: '打开 Kumocade', click: showLauncher }];

  if (running.length) {
    items.push({ type: 'separator' });
    items.push({ label: `正在运行（${running.length}）`, enabled: false });
    for (const r of running) {
      items.push({
        label: (r.muted ? '静音 · ' : '') + r.label,
        submenu: [
          {
            label: '切到前台',
            click: () => {
              const st = gameWindows.get(r.winId);
              if (st) focusInstance(st);
            }
          },
          {
            label: '关闭这个游戏',
            click: () => {
              const st = gameWindows.get(r.winId);
              if (st) shutdownSession(st);
            }
          }
        ]
      });
    }
    items.push({ type: 'separator' });
    items.push({
      label: '全部关闭',
      click: () => {
        for (const st of [...gameWindows.values()]) shutdownSession(st);
      }
    });
  }

  items.push({ type: 'separator' });
  items.push({
    label: '退出 Kumocade',
    click: () => {
      isQuitting = true;
      app.quit();
    }
  });

  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(running.length
    ? `Kumocade · ${running.length} 个游戏运行中`
    : 'Kumocade · 云游戏中心');
}

// ────────────────────────────────────────────────────────────
// 8. 游戏窗口
// ────────────────────────────────────────────────────────────

let sleepBlockerId = null;

function setKeepAwake(on) {
  if (on && sleepBlockerId === null && config.settings.preventSleep) {
    sleepBlockerId = powerSaveBlocker.start('prevent-display-sleep');
  } else if (!on && sleepBlockerId !== null) {
    try { powerSaveBlocker.stop(sleepBlockerId); } catch (e) {}
    sleepBlockerId = null;
  }
}

/** 实例是否还活着（网页实例看窗口，外部实例看进程） */
function isSessionAlive(s) {
  if (!s) return false;
  if (s.kind === 'external') return !s.exited;
  return !!s.win && !s.win.isDestroyed();
}

function closeGameWindow(win) {
  if (!win || win.isDestroyed()) return;
  win.close();
}

/** 返回启动器：不动游戏进程，只把窗口最小化让位，随时能切回来 */
function backToLauncher(win) {
  if (!win || win.isDestroyed()) return;
  // 记住进来时是不是全屏，切回来要原样恢复，否则串流会掉成窗口模式
  const st = [...gameWindows.values()].find((s) => s.win === win);
  if (st) st.wasFullScreen = win.isFullScreen();
  if (win.isFullScreen()) win.setFullScreen(false);
  // 等全屏切换动画走完再最小化，两个动作叠在一起会互相打架
  setTimeout(() => {
    if (win.isDestroyed()) return;
    win.minimize();
    showLauncher();
  }, 140);
}

/** 结算一次游玩时长，避免 close / before-quit 重复累加 */
function finalizeGameSession(st) {
  if (!st || st.counted) return;
  st.counted = true;
  addPlaySeconds(st.platform.id, (Date.now() - st.startedAt) / 1000);
}

/** 把某个实例切到前台 */
function focusInstance(st) {
  if (!isSessionAlive(st)) return false;
  if (st.kind === 'external') {
    externalModule.activateWindow(st.platform, st.pid);
    return true;
  }
  if (st.win.isMinimized()) st.win.restore();
  st.win.show();
  st.win.focus();
  // 从启动器切回游戏时，恢复上次的全屏状态（回来一次掉窗口模式的问题就出在这）
  if (st.wasFullScreen && !st.win.isFullScreen()) {
    st.win.setFullScreen(true);
    st.wasFullScreen = false;
  }
  return true;
}

/** 统一关闭一个实例，两种类型都走这里 */
function shutdownSession(st) {  if (!st) return false;
  if (st.kind === 'external') {
    externalModule.close(st, externalCtx);
    return true;
  }
  if (!st.win || st.win.isDestroyed()) return false;
  st.win.close();
  return true;
}

/** 所有实例都关掉之后，把启动器放回来 */
function afterAllSessionsClosed() {
  if (gameWindows.size > 0) return;
  setKeepAwake(false);
  if (launcher && !launcher.isDestroyed()) {
    if (launcher.isMinimized()) launcher.restore();
    launcher.show();
  }
}

/** 启动游戏后启动器怎么让位：收进托盘 / 最小化 / 不动 */
function recedeLauncher() {
  if (!launcher || launcher.isDestroyed()) return;
  const mode = config.settings.launcherOnLaunch || 'minimize';
  if (mode === 'keep') return;
  if (mode === 'minimize') {
    launcher.minimize();
    return;
  }
  launcher.hide();
}

/** 同一平台已经开着的实例 */
function instancesOf(platformId) {
  return [...gameWindows.values()].filter(
    (s) => isSessionAlive(s) && s.platform.id === platformId
  );
}

let memCache = { at: 0, map: new Map() };

/** Electron 进程内存（KB → MB）。2 秒缓存，避免 focus/blur 高频调用拖慢主进程 */
function memoryMap() {
  const now = Date.now();
  if (now - memCache.at < 2000) return memCache.map;
  const map = new Map();
  try {
    for (const m of app.getAppMetrics()) {
      const kb = (m.memory && m.memory.workingSetSize) || 0;
      map.set(m.pid, Math.round(kb / 1024));
    }
  } catch (e) {}
  memCache = { at: now, map };
  return map;
}

function sessionMemMB(s) {
  if (!s.win || s.win.isDestroyed()) return 0;
  try {
    return memoryMap().get(s.win.webContents.getOSProcessId()) || 0;
  } catch (e) {
    return 0;
  }
}

/** 托盘 & 启动器共用的运行中快照 */
function runningSnapshot() {
  return [...gameWindows.values()]
    .filter((s) => isSessionAlive(s))
    .sort((a, b) => a.startedAt - b.startedAt)
    .map((s) => ({
      winId: s.win ? s.win.id : s.id,
      kind: s.kind || 'web',
      platformId: s.platform.id,
      name: s.platform.name,
      label: s.label,
      instanceIndex: s.instanceIndex,
      glyph: s.platform.glyph || (s.platform.name || '云').slice(0, 1),
      avatar: s.platform.avatar || '',
      accent: safeColor(s.platform.accent, '#4d7cfe'),
      accent2: safeColor(s.platform.accent2, '#9d6bff'),
      startedAt: s.startedAt,
      memMB: sessionMemMB(s),
      muted: s.win && !s.win.isDestroyed() ? s.win.webContents.isAudioMuted() : false,
      focused: s.win && !s.win.isDestroyed() ? s.win.isFocused() : false,
      fullscreen: s.win && !s.win.isDestroyed() ? s.win.isFullScreen() : false
    }));
}

/** 启动器开着的时候推送一次运行列表 */
function notifyRunningChanged() {
  if (launcher && !launcher.isDestroyed() && launcher.isVisible()) {
    launcher.webContents.send('cp:running-changed', runningSnapshot());
  }
}

// ── 外部程序（官方 PC 客户端）实例的宿主上下文 ──

let externalSeq = 0;
function nextExternalId() {
  externalSeq += 1;
  return -(1000 + externalSeq);
}

const externalCtx = {
  instancesOf,
  nextId: nextExternalId,
  cachedPath: (platformId) => config.externalPaths[platformId] || '',

  register(session) {
    gameWindows.set(session.id, session);
    markPlayed(session.platform.id);
    setKeepAwake(true);
    updateTrayMenu();
  },

  drop(id) {
    gameWindows.delete(id);
    updateTrayMenu();
  },

  onClosed() {
    afterAllSessionsClosed();
    if (launcher && !launcher.isDestroyed()) {
      launcher.webContents.send('cp:running-changed', runningSnapshot());
    }
  },

  finalize: finalizeGameSession,

  notify() {
    if (launcher && !launcher.isDestroyed()) {
      launcher.webContents.send('cp:running-changed', runningSnapshot());
    }
  },

  hideLauncher: recedeLauncher,

  onError(platform, err) {
    console.error('[external] 启动失败:', platform && platform.name, err && err.message || err);
  }
};

// ── 网页云游戏实例的宿主上下文 ──

const webCtx = {
  appRoot: __dirname,
  settings: () => config.settings,
  instancesOf,
  focusInstance,
  finalizeGameSession,
  notifyRunningChanged,
  updateTrayMenu,
  setKeepAwake,
  markPlayed,
  safeColor,
  hardenSession,
  applyWebRTC,
  attachKeyboardShield,
  setWinFrameRate,
  clipCursor: clipCursorTo,
  releaseCursor: releaseCursorClip,
  logLine,

  register(record) {
    gameWindows.set(record.win.id, record);
    markPlayed(record.platform.id);
    setKeepAwake(true);
    updateTrayMenu();
  },

  drop(winId) {
    gameWindows.delete(winId);
    updateTrayMenu();
  },

  onClosed() {
    afterAllSessionsClosed();
    if (launcher && !launcher.isDestroyed()) {
      launcher.webContents.send('cp:running-changed', runningSnapshot());
    }
  },

  hideLauncher: recedeLauncher
};

function launchPlatform(platformOrId, options = {}) {
  const platform = typeof platformOrId === 'string'
    ? findPlatform(platformOrId)
    : platformOrId;

  if (!platform) {
    return { ok: false, error: '平台不存在：' + platformOrId };
  }

  // 实例上限：复用已有实例不算新增，只有真正新开才拦
  const aliveNow = instancesOf(platform.id);
  const willReuse = aliveNow.length > 0 && !options.newInstance;
  if (!willReuse) {
    const limit = config.settings.maxInstances || 4;
    const total = [...gameWindows.values()].filter(isSessionAlive).length;
    if (total >= limit) {
      return {
        ok: false,
        error: `最多同时运行 ${limit} 个实例，先关掉一个再开（可在设置里调整上限）`
      };
    }
  }

  // 外部程序类平台（官方 PC 客户端）：交给 external 模块托管
  if (platform.kind === 'external') {
    try {
      return externalModule.launch(platform, options, externalCtx);
    } catch (err) {
      console.error('[launch] 外部模块失败:', err);
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  // 网页云游戏：交给 web 模块（窗口生命周期、分区、静音、帧率都在模块里）
  try {
    return webModule.launch(platform, options, webCtx);
  } catch (err) {
    console.error('[launch] web 模块失败:', err);
    return { ok: false, error: String(err && err.message || err) };
  }
}


// ────────────────────────────────────────────────────────────
// 8. IPC
// ────────────────────────────────────────────────────────────

ipcMain.handle('cp:open-external', (e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
    return true;
  }
  return false;
});

ipcMain.handle('cp:platforms', () => platformsForRenderer());

// ── 多开：运行中实例的查询与控制 ──
ipcMain.handle('cp:running', () => runningSnapshot());

ipcMain.handle('cp:game:focus', (e, winId) => {
  const st = gameWindows.get(Number(winId));
  if (!st) return { ok: false, error: '实例已关闭' };
  focusInstance(st);
  return { ok: true };
});

ipcMain.handle('cp:game:mute', (e, winId, muted) => {
  const st = gameWindows.get(Number(winId));
  if (!isSessionAlive(st)) return { ok: false, error: '实例已关闭' };
  if (st.kind === 'external' || !st.win) {
    return { ok: false, error: '外部客户端的声音请在它自己的窗口里调整' };
  }
  st.win.webContents.setAudioMuted(!!muted);
  st.muted = !!muted;
  updateTrayMenu();
  if (launcher && !launcher.isDestroyed()) {
    launcher.webContents.send('cp:running-changed', runningSnapshot());
  }
  return { ok: true, muted: !!muted };
});

ipcMain.handle('cp:game:close', (e, winId) => {
  const st = gameWindows.get(Number(winId));
  if (!isSessionAlive(st)) return { ok: false, error: '实例已关闭' };
  shutdownSession(st);
  return { ok: true };
});

ipcMain.handle('cp:game:fullscreen', (e, winId) => {
  const st = gameWindows.get(Number(winId));
  if (!isSessionAlive(st)) return { ok: false };
  if (st.kind === 'external' || !st.win) {
    return { ok: false, error: '外部客户端请用自身的全屏' };
  }
  st.win.setFullScreen(!st.win.isFullScreen());
  return { ok: true, fullscreen: st.win.isFullScreen() };
});

// HUD 左上角的平台图标：远程页面取不到本地文件，这里转成 data URI 给它
const avatarCache = new Map();
function platformAvatarUri(platform) {
  const rel = platform && platform.avatar;
  if (!rel) return '';
  if (avatarCache.has(rel)) return avatarCache.get(rel);
  let uri = '';
  try {
    const file = path.join(__dirname, 'src', rel);
    const buf = fs.readFileSync(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'image/png';
    uri = 'data:' + mime + ';base64,' + buf.toString('base64');
  } catch (err) {
    uri = '';
  }
  avatarCache.set(rel, uri);
  return uri;
}

ipcMain.handle('cp:avatar', (e) => {
  for (const st of gameWindows.values()) {
    if (st.win && !st.win.isDestroyed() && st.win.webContents.id === e.sender.id) {
      return platformAvatarUri(st.platform);
    }
  }
  return '';
});

// 外部客户端探测：先看缓存/候选路径，再查注册表
ipcMain.handle('cp:external:detect', (e, platformId) => {
  const platform = findPlatform(platformId);
  if (!platform) return { ok: false, error: '平台不存在' };

  const local = externalModule.detect(platform, config.externalPaths[platform.id]);
  if (local.found) {
    if (config.externalPaths[platform.id] !== local.exePath) {
      config.externalPaths[platform.id] = local.exePath;
      saveConfig();
    }
    return { ok: true, found: true, exePath: local.exePath };
  }

  return new Promise((resolve) => {
    externalModule.detectFromRegistry(platform, (hit) => {
      if (hit) {
        config.externalPaths[platform.id] = hit.exePath;
        saveConfig();
        resolve({ ok: true, found: true, exePath: hit.exePath });
      } else {
        resolve({
          ok: true,
          found: false,
          needInstall: true,
          downloadUrl: platform.downloadUrl || ''
        });
      }
    });
  });
});

ipcMain.handle('cp:settings:get', () => ({
  settings: config.settings,
  version: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
  ua: currentUA(),
  userData: USER_DIR
}));

// ── 网页缓存：查占用 / 一键清（只清 HTTP 缓存，不动登录态和 localStorage）──
let cacheInfoMemo = { at: 0, value: null };

ipcMain.handle('cp:cache:info', () => {
  // 统计要递归扫目录，30 秒内复用上一次结果，免得反复开关设置时卡主进程
  if (cacheInfoMemo.value && Date.now() - cacheInfoMemo.at < 30000) {
    return cacheInfoMemo.value;
  }
  const names = partitionNames();
  let bytes = 0;
  for (const n of names) bytes += dirSize(path.join(PARTITIONS_DIR, n));
  const info = { bytes, partitions: names.length };
  cacheInfoMemo = { at: Date.now(), value: info };
  return info;
});

ipcMain.handle('cp:cache:clear', async () => {
  const names = partitionNames();
  let cleared = 0;
  for (const n of names) {
    try {
      await session.fromPartition('persist:' + n).clearCache();
      cleared++;
    } catch (e) {
      // 某个分区正被占用就跳过
    }
  }
  let bytes = 0;
  for (const n of names) bytes += dirSize(path.join(PARTITIONS_DIR, n));
  const info = { bytes, partitions: names.length };
  cacheInfoMemo = { at: Date.now(), value: info };
  logLine('cache', '清理 ' + cleared + ' 个分区，剩余 ' + Math.round(bytes / 1048576) + ' MB');
  return { bytes, cleared };
});

ipcMain.handle('cp:settings:set', (e, patch) => {
  const next = Object.assign({}, config.settings, patch || {});
  config.settings = Object.assign({}, DEFAULT_SETTINGS, next);
  saveConfig();

  // 网络策略变更要立即作用到已开的 session，不然要等下次启动才生效
  const p = patch || {};
  if ('proxyMode' in p || 'proxyRules' in p) {
    hardenedSessions.forEach((ses) => applyNetworkPolicy(ses));
  }
  if ('publicInterfaceOnly' in p) {
    gameWindows.forEach((s) => {
      if (s.win && !s.win.isDestroyed()) applyWebRTC(s.win.webContents);
    });
  }

  // 性能模式变更：立刻给所有实例重新算一遍帧率
  if ('performanceMode' in p) {
    gameWindows.forEach((s) => {
      if (s.win && !s.win.isDestroyed()) setWinFrameRate(s.win, s.win.isFocused());
    });
  }

  return config.settings;
});

ipcMain.handle('cp:launch', (e, id, options) => {
  try {
    return launchPlatform(id, options || {});
  } catch (err) {
    console.error('[launch] 失败:', err);
    return { ok: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('cp:platform:save', (e, platform) => {
  if (!platform || !platform.id) return { ok: false, error: '缺少 id' };
  const idx = config.customPlatforms.findIndex((p) => p.id === platform.id);
  const clean = {
    id: platform.id,
    name: platform.name || '未命名平台',
    sub: platform.sub || 'Custom',
    group: '自定义',
    url: platform.url,
    accent: platform.accent || '#4d7cfe',
    accent2: platform.accent2 || '#9d6bff',
    glyph: platform.glyph || (platform.name || '云').slice(0, 1),
    tags: Array.isArray(platform.tags) ? platform.tags : ['自定义'],
    note: platform.note || '',
    featured: false
  };
  if (idx >= 0) config.customPlatforms[idx] = clean;
  else config.customPlatforms.push(clean);
  saveConfig();
  return { ok: true, platform: clean };
});

ipcMain.handle('cp:platform:remove', (e, id) => {
  config.customPlatforms = config.customPlatforms.filter((p) => p.id !== id);
  delete config.stats[id];
  saveConfig();
  return { ok: true };
});

ipcMain.on('cp:window', (e, action) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  switch (action) {
    case 'minimize': win.minimize(); break;
    case 'maximize': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
    case 'close': win.close(); break;
    case 'fullscreen': win.setFullScreen(!win.isFullScreen()); break;
  }
});

// 音量：Electron 没有窗口音量 API，转发给页面里注入的 __cpSetVolume
ipcMain.on('cp:volume', (e, v) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || win.isDestroyed()) return;
  const vol = Math.max(0, Math.min(1, Number(v)));
  if (!Number.isFinite(vol)) return;
  e.sender
    .executeJavaScript('window.__cpSetVolume && window.__cpSetVolume(' + vol + ')', true)
    .catch(() => {});
});

// 来自游戏页面 HUD 的指令
ipcMain.on('cp:game-action', (e, payload) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  const action = payload && payload.action;

  switch (action) {
    case 'home':
    case 'close':
      closeGameWindow(win);
      break;

    case 'back':
      backToLauncher(win);
      break;

    case 'fullscreen':
      win.setFullScreen(!win.isFullScreen());
      e.sender.send('cp:toast', {
        text: win.isFullScreen() ? '已进入全屏' : '已退出全屏'
      });
      break;

    case 'reload':
      e.sender.reload();
      break;

    case 'devtools':
      if (config.settings.allowDevTools) e.sender.toggleDevTools();
      else e.sender.send('cp:toast', { text: '开发者工具已在设置中关闭' });
      break;

    case 'hide-hud':
      e.sender.send('cp:hud-hide');
      break;

    case 'mute': {
      const muted = !e.sender.isAudioMuted();
      e.sender.setAudioMuted(muted);
      const st = gameWindows.get(win.id);
      if (st) st.muted = muted;
      updateTrayMenu();
      e.sender.send('cp:muted', muted);
      e.sender.send('cp:toast', { text: muted ? '当前窗口已静音' : '已恢复声音' });
      break;
    }

    case 'switch': {
      const running = runningSnapshot();
      if (running.length <= 1) {
        e.sender.send('cp:toast', { text: '当前只有这一个游戏在运行' });
        break;
      }
      Menu.buildFromTemplate(
        running.map((r) => ({
          label: r.label + (r.focused ? '（当前）' : ''),
          type: 'normal',
          click: () => {
            const target = gameWindows.get(r.winId);
            if (target) focusInstance(target);
          }
        }))
      ).popup({ window: win });
      break;
    }

    case 'stats': {
      const st = [...gameWindows.values()].find((s) => s.win === win);
      const seconds = st ? Math.floor((Date.now() - st.startedAt) / 1000) : 0;
      const h = Math.floor(seconds / 3600);
      const m = Math.floor((seconds % 3600) / 60);
      e.sender.send('cp:toast', {
        text: `本次已游玩 ${h > 0 ? h + ' 小时 ' : ''}${m} 分钟`
      });
      break;
    }
  }
});

// ────────────────────────────────────────────────────────────
// 9. 应用生命周期
// ────────────────────────────────────────────────────────────

// 自检模式独占运行：不参与单实例锁，避免和用户正在用的正式实例互踢
const gotLock = isTestMode ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (launcher && !launcher.isDestroyed()) {
      if (launcher.isMinimized()) launcher.restore();
      launcher.show();
      launcher.focus();
    }
    for (const [, st] of gameWindows) {
      if (isSessionAlive(st)) focusInstance(st);
    }
  });

  // 移除默认菜单：否则 Ctrl+R / Ctrl+W / F11 会被菜单 accelerator 抢走
  Menu.setApplicationMenu(null);

  app.whenReady()
    .then(() => {
      // 启动器本身的 session 也要用干净 UA
      hardenSession(session.defaultSession);
      // 先把已删平台留下的分区清掉，再开窗口
      pruneOrphanPartitions();
      createTray();
      createLauncher();

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createLauncher();
      });
    })
    .catch((err) => {
      logLine('ready', errText(err));
      try {
        dialog.showErrorBox(
          'Kumocade 启动失败',
          String((err && err.message) || err) + '\n\n日志：' + LOG_PATH
        );
      } catch (e) {}
      app.quit();
    });

  // ── 进程崩溃：记录 + 该救的救一次 ──
  const crashMarks = new Map();

  app.on('render-process-gone', (event, contents, details) => {
    logLine('render-gone', (details.reason || '?') + ' exitCode=' + details.exitCode);
    if (details.reason === 'clean-exit') return;

    const win = BrowserWindow.fromWebContents(contents);
    if (!win || win.isDestroyed()) return;

    // 启动器页面没有状态可丢，直接重载
    if (launcher && win.id === launcher.id) {
      win.webContents.reload();
      return;
    }

    const st = gameWindows.get(win.id);
    if (!st || st.kind !== 'web') return;

    // 30 秒内连续崩三次就别再自动重载了，重载也救不回来
    const now = Date.now();
    const mark = crashMarks.get(win.id) || { n: 0, at: 0 };
    if (now - mark.at > 30000) mark.n = 0;
    mark.n += 1;
    mark.at = now;
    crashMarks.set(win.id, mark);
    if (mark.n > 2) {
      logLine('render-gone', '窗口 ' + win.id + ' 连续崩溃，停止自动重载');
      return;
    }

    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload();
    }, 500);
  });

  app.on('child-process-gone', (event, details) => {
    logLine('child-gone', (details.type || '?') + ' ' + (details.reason || '?') + ' exitCode=' + details.exitCode);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    stopCursorProc();
    for (const [, st] of gameWindows) {
      finalizeGameSession(st);
      // 外部客户端是 Kumocade 拉起来的，退出时连同子进程一起收掉，避免留下孤儿
      if (st.kind === 'external' && !st.exited) {
        st.exited = true;
        externalModule.killTreeSync(st.pid);
      }
    }
  });
}
