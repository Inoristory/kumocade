'use strict';

/**
 * Kumocade 启动模块 · external
 *
 * 用于「只有官方 PC 客户端、没有可用网页版」的平台（典型：云·绝区零）。
 *
 * 逆向结论（ZenlessZoneZeroCloud 3.4.0）：
 *   官方客户端是 Qt5 + Qt WebEngine 应用，网页层只负责登录与协议确认，
 *   真正的串流由原生 rtc_sdk_client.dll / transport_engine.dll 完成，
 *   视频解码走 media_engine_receiver.dll + FFmpeg（avcodec-61.dll）。
 *   因此无法用网页壳复刻，只能以「外部程序」方式托管。
 *
 * 本模块职责：
 *   1. 探测官方客户端安装位置（配置路径 → 候选路径 → 注册表）
 *   2. 启动进程并登记为一个运行实例（无 BrowserWindow）
 *   3. 关闭实例时用 taskkill /T 结束整棵进程树
 *   4. 已运行时把官方窗口切到前台
 */

const fs = require('fs');
const path = require('path');
const { spawn, execFile, spawnSync } = require('child_process');

// ── 路径处理 ──

function expandEnv(input) {
  return String(input || '').replace(/%([^%]+)%/g, (m, name) => {
    const v = process.env[name];
    return v ? v : m;
  });
}

/** 平台声明的全部可尝试路径 */
function candidatePaths(platform) {
  const list = [];
  if (platform.exePath) list.push(platform.exePath);
  if (Array.isArray(platform.candidates)) list.push.apply(list, platform.candidates);
  return list.map(expandEnv).filter(Boolean);
}

/**
 * 同步探测客户端，命中即返回。
 * cachedPath 来自上次探测结果（持久化在配置里），优先级最高。
 */
function detect(platform, cachedPath) {
  const tries = [];
  if (cachedPath) tries.push(expandEnv(cachedPath));
  tries.push.apply(tries, candidatePaths(platform));

  for (const p of tries) {
    try {
      if (p && fs.existsSync(p) && fs.statSync(p).isFile()) {
        return { found: true, exePath: p, dir: path.dirname(p) };
      }
    } catch (e) {
      // 路径非法直接跳过
    }
  }
  return { found: false };
}

/** 从注册表补一次探测，用于用户装在非默认目录的情况 */
function detectFromRegistry(platform, callback) {
  if (process.platform !== 'win32') return callback(null);

  const needle = (platform.registryName || platform.name || '').replace(/'/g, "''");
  if (!needle) return callback(null);

  const exeName = platform.exeName || path.basename(expandEnv(platform.exePath || ''));
  if (!exeName) return callback(null);

  const script = [
    "$ErrorActionPreference='SilentlyContinue';",
    "$keys=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');",
    "Get-ItemProperty $keys | Where-Object { $_.DisplayName -like '*" + needle + "*' } |",
    'Select-Object -First 1 -ExpandProperty InstallLocation'
  ].join(' ');

  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, timeout: 8000 },
    (err, stdout) => {
      if (err) return callback(null);
      const dir = String(stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
      if (!dir) return callback(null);
      const exe = path.join(dir, exeName);
      try {
        if (fs.existsSync(exe)) return callback({ found: true, exePath: exe, dir, source: 'registry' });
      } catch (e) {}
      callback(null);
    }
  );
}

// ── 进程工具 ──

/**
 * 结束整棵进程树。
 * Qt 客户端会拉起 QtWebEngineProcess，只 kill 父进程会留下孤儿，
 * 所以统一走 taskkill /T /F。
 */
function killTree(pid, callback) {
  if (!pid) return callback && callback();
  execFile(
    'taskkill',
    ['/PID', String(pid), '/T', '/F'],
    { windowsHide: true, timeout: 8000 },
    () => callback && callback()
  );
}

/** 同步版本，只在退出应用时用，保证进程树一定被收掉 */
function killTreeSync(pid) {
  if (!pid) return;
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      timeout: 6000
    });
  } catch (e) {
    try { process.kill(pid); } catch (e2) {}
  }
}

/** 把官方客户端窗口切到前台 */
function activateWindow(platform, pid) {
  if (process.platform !== 'win32') return;

  const title = String(platform.windowTitle || platform.name || '').replace(/'/g, "''");
  const parts = ["$ErrorActionPreference='SilentlyContinue'", '$w=New-Object -ComObject WScript.Shell'];
  if (title) parts.push("$w.AppActivate('" + title + "') | Out-Null");
  if (pid) parts.push('$w.AppActivate(' + Number(pid) + ') | Out-Null');

  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', parts.join('; ')],
    { windowsHide: true, timeout: 5000 },
    () => {}
  );
}

// ── 模块接口 ──

/**
 * 启动外部平台。
 *
 * @param {object} platform 平台定义（kind='external'）
 * @param {object} options  { newInstance }
 * @param {object} ctx      主进程注入的上下文：
 *                          { instancesOf, register, onClosed, finalize, notify, hideLauncher, cachedPath }
 * @returns {object} { ok, winId?, reused?, needInstall?, downloadUrl?, error? }
 */
function launch(platform, options, ctx) {
  const existing = ctx.instancesOf(platform.id).filter((s) => s.kind === 'external' && !s.exited);

  // 官方客户端绝大多数是单实例：已经在跑就把窗口叫到前台
  if (existing.length) {
    const st = existing[existing.length - 1];
    activateWindow(platform, st.pid);
    return { ok: true, reused: true, winId: st.id, kind: 'external' };
  }

  const hit = detect(platform, ctx.cachedPath && ctx.cachedPath(platform.id));
  if (!hit.found) {
    return {
      ok: false,
      needInstall: true,
      kind: 'external',
      error: '未检测到「' + platform.name + '」官方客户端',
      downloadUrl: platform.downloadUrl || ''
    };
  }

  let child;
  try {
    child = spawn(hit.exePath, [], {
      cwd: hit.dir,
      detached: false,
      stdio: 'ignore',
      windowsHide: false
    });
  } catch (err) {
    return { ok: false, error: '启动失败：' + (err && err.message || err) };
  }

  const id = ctx.nextId();
  const session = {
    id,
    kind: 'external',
    win: null,
    proc: child,
    pid: child.pid,
    exePath: hit.exePath,
    platform,
    label: platform.name,
    partition: '',
    instanceIndex: 0,
    startedAt: Date.now(),
    muted: false,
    counted: false,
    exited: false
  };

  child.on('error', (err) => {
    session.exited = true;
    ctx.finalize(session);
    ctx.drop(id);
    ctx.notify();
    if (ctx.onError) ctx.onError(platform, err);
  });

  child.on('exit', () => {
    if (session.exited) return;
    session.exited = true;
    ctx.finalize(session);
    ctx.drop(id);
    ctx.onClosed(session);
  });

  ctx.register(session);
  ctx.hideLauncher();
  ctx.notify();

  return { ok: true, winId: id, kind: 'external', pid: child.pid, exePath: hit.exePath };
}

/** 关闭外部实例 */
function close(session, ctx) {
  if (!session) return;
  if (session.exited) {
    ctx.drop(session.id);
    return;
  }
  session.exited = true;
  ctx.finalize(session);
  killTree(session.pid, () => {
    ctx.drop(session.id);
    if (ctx.onClosed) ctx.onClosed(session);
  });
}

/** 外部实例不支持静音 / 全屏，返回 false 让上层统一提示 */
function supports(feature) {
  return false;
}

module.exports = {
  kind: 'external',
  launch,
  close,
  detect,
  detectFromRegistry,
  activateWindow,
  killTree,
  killTreeSync,
  supports
};
