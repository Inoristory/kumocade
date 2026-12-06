'use strict';

/**
 * Kumocade 启动模块 · web
 *
 * 网页云游戏平台的实例宿主。一个实例 = 一个无边框 BrowserWindow：
 *   · 独立 session 分区（persist:cp-<id>[-n]），同平台多开可以登不同账号
 *   · 注入 game-preload.js，页面里叠一层 HUD（状态 / 静音 / 全屏 / 置顶）
 *   · 接管浏览器快捷键，关掉后台节流与遮挡计算
 *   · 多开时非当前窗口自动静音、按性能模式降帧
 *
 * 主进程只负责三件事：找平台、查实例上限、把这里返回的结果原样交回去。
 * 依赖全部通过 ctx 注入，模块本身不感知配置存储与托盘的具体实现。
 */

const path = require('path');
const { BrowserWindow, session, screen } = require('electron');

// 注入主世界、且在文档创建时就落地的脚本。
//
// 一、焦点守卫：exitPointerLock 是异步落地的，手快时 Alt 和 Tab 挨得太近，
//     窗口可能先失焦，客户端那一刻读到 hasFocus() === false 就会给云端补 Esc。
//     Alt 按下后的一小段时间窗内把 hasFocus() 稳定成 true，无论客户端什么时候
//     读，得到的都是「用户自己要退出」。时间窗外交回原生实现。
// 二、探针：记录客户端注册的焦点 / 锁相关监听器，用来反推它的判断依据。
const FOCUS_GUARD_SRC = `(function () {
  window.__guardRan = 1;
  var until = 0;

  window.addEventListener('keydown', function (e) {
    if (e.key === 'Alt' && !e.repeat) until = Date.now() + 1500;
  }, true);

  var origHasFocus = Document.prototype.hasFocus;
  Document.prototype.hasFocus = function () {
    if (Date.now() < until) return true;
    return origHasFocus.call(this);
  };

  try {
    var origAdd = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      // 客户端并不监听 pointerlockchange，它靠 blur 判断「用户切走了」，
      // 然后给云端补一个 Esc。我们在 Alt 之后自己退锁它是不知道的，
      // 所以这段时间里把 blur 吞掉，让它以为窗口一直有焦点。
      // 隔离世界里的 preload 和主进程的窗口事件不经过这层，不受影响。
      if (type === 'blur' && typeof fn === 'function') {
        var wrapped = function (ev) {
          if (Date.now() < until) {
            window.__blurSwallowed = (window.__blurSwallowed || 0) + 1;
            try { if (window.__kumoProbe) window.__kumoProbe.report('blur swallowed #' + window.__blurSwallowed); } catch (e) {}
            // 只吞 blur 会让客户端一直停在「还在游玩中」，输入通道还按指针锁定
            // 那一套走，普通鼠标点击它不认，得等它自己超时兜回来。
            // 补一个 focus 进去，把它的输入状态就地复位。
            setTimeout(function () {
              try {
                if (window.__kumoProbe) window.__kumoProbe.report('fake focus dispatched');
                window.dispatchEvent(new Event('focus'));
              } catch (e) {}
            }, 80);
            return;
          }
          return fn.call(this, ev);
        };
        return origAdd.call(this, type, wrapped, opts);
      }
      if (type === 'pointerlockchange' || type === 'pointerlockerror' || type === 'visibilitychange' || type === 'focus') {
        try {
          var body = (typeof fn === 'function') ? fn.toString().replace(/\\s+/g, ' ').slice(0, 320) : typeof fn;
          if (window.__kumoProbe) window.__kumoProbe.report(type + ' >> ' + body);
        } catch (e) {}
      }
      return origAdd.call(this, type, fn, opts);
    };
  } catch (e) {}

  try {
    if (window.__kumoProbe) window.__kumoProbe.report('hook-installed @' + document.readyState);
  } catch (e) {}
})();`;

function launch(platform, options, ctx) {
  const settings = ctx.settings();
  const existing = ctx.instancesOf(platform.id);

  // 已经开着就切回去，除非明确要求新开一个
  if (existing.length && !options.newInstance) {
    const last = existing[existing.length - 1];
    ctx.focusInstance(last);
    return { ok: true, reused: true, winId: last.win ? last.win.id : last.id };
  }

  // 实例序号从 0 起，决定 session 分区与窗口标题后缀
  let instanceIndex = 0;
  if (existing.length) {
    const used = new Set(existing.map((s) => s.instanceIndex));
    while (used.has(instanceIndex)) instanceIndex++;
  }

  let partition;
  if (options.sharedSession && existing.length) {
    partition = existing[0].partition;
  } else if (instanceIndex === 0) {
    partition = 'persist:cp-' + platform.id;
  } else {
    partition = 'persist:cp-' + platform.id + '-' + (instanceIndex + 1);
  }

  const label = instanceIndex === 0 ? platform.name : platform.name + ' #' + (instanceIndex + 1);

  const ses = session.fromPartition(partition);
  ctx.hardenSession(ses);

  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  const platformInfo = Buffer.from(JSON.stringify({
    id: platform.id,
    name: label,
    accent: ctx.safeColor(platform.accent, '#4d7cfe'),
    accent2: ctx.safeColor(platform.accent2, '#9d6bff'),
    url: platform.url
  }), 'utf8').toString('base64');

  const childWebPrefs = {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    backgroundThrottling: false,
    partition,
    spellcheck: false,
    preload: path.join(ctx.appRoot, 'game-preload.js'),
    additionalArguments: ['--cp-platform=' + platformInfo, '--cp-hud=1']
  };

  const win = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    show: false,
    backgroundColor: '#000000',
    title: label,
    icon: path.join(ctx.appRoot, 'build', 'icon.png'),
    fullscreenable: true,
    fullscreen: !!settings.autoFullscreen,
    autoHideMenuBar: true,
    webPreferences: childWebPrefs
  });

  win.setMenuBarVisibility(false);

  const wc = win.webContents;
  ctx.applyWebRTC(wc);
  ctx.attachKeyboardShield(wc, win);

  // 主世界脚本必须早于页面内联脚本，否则客户端已经把 hasFocus 取成引用，
  // 补丁就落空了。preload 里的 webFrame.executeJavaScript 实测排在它们之后
  // （连页面注册的监听器都抓不到），所以改走调试协议，在文档创建时注入。
  // 注册动作放到下面的 guardReady，加载导航前先等它完成。

  // 页面自己请求 HTML 全屏时改成窗口全屏，否则 HUD 会被浏览器全屏盖住
  let lastFsForceAt = 0;
  wc.on('enter-html-full-screen', () => {
    if (win.isFullScreen()) return;
    lastFsForceAt = Date.now();
    win.setFullScreen(true);
  });

  // OAuth / 第三方登录弹窗：放行，但套同一套输入网关与 session
  wc.setWindowOpenHandler(() => ({
    action: 'allow',
    overrideBrowserWindowOptions: {
      frame: false,
      width: 560,
      height: 720,
      backgroundColor: '#0b0d12',
      autoHideMenuBar: true,
      webPreferences: Object.assign({}, childWebPrefs, {
        additionalArguments: ['--cp-platform=' + platformInfo, '--cp-hud=0']
      })
    }
  }));

  wc.on('did-create-window', (child) => {
    child.setMenuBarVisibility(false);
    ctx.attachKeyboardShield(child.webContents, child);
  });

  // 加载状态同步给 HUD
  const sendStatus = (payload) => {
    if (!win.isDestroyed()) wc.send('cp:status', payload);
  };

  wc.on('did-start-loading', () => sendStatus({ state: 'loading' }));

  wc.on('did-stop-loading', () => {
    sendStatus({ state: 'ready', fullscreen: win.isFullScreen() });
  });

  wc.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (code === -3) return; // 主动取消，不算失败
    sendStatus({ state: 'error', code, desc, url });
  });

  wc.on('render-process-gone', (e, details) => {
    sendStatus({ state: 'crashed', reason: details.reason });
  });

  wc.on('unresponsive', () => sendStatus({ state: 'unresponsive' }));

  // 不弹 Electron 默认右键菜单，交给页面自己的逻辑
  wc.on('context-menu', (e) => {
    e.preventDefault();
  });

  // 云游戏页面普遍挂了 beforeunload（防刷新 / 防误关），Electron 遇到它会静默取消关闭，
  // 表现就是「Alt+F4 和关闭按钮都没反应」。这里统一放行，退出永远以本应用为准。
  wc.on('will-prevent-unload', (e) => {
    e.preventDefault();
  });

  win.once('ready-to-show', () => {
    win.show();
    if (settings.autoFullscreen) win.setFullScreen(true);
  });

  // 帧率：开局按当前焦点状态给一次基准值
  ctx.setWinFrameRate(win, win.isFocused());

  // 多开时只有当前窗口出声，避免几路串流声音叠在一起
  //
  // 全屏窗口会压在其他应用上面，看着像「置顶」。但不能一见失焦就退全屏：
  // 输入法候选框、系统通知、全屏切换动画本身都会短暂抢焦点，立刻切会来回抖。
  // 所以做成「迟滞」：失焦后等 700ms，确实还没回来才退全屏；焦点一回来就取消待办。
  let fullscreenSuspended = false; // 是我们为了让位才退的全屏，焦点回来要恢复
  let fsTimer = null;              // 待执行的「退全屏」
  let fsAnimating = false;         // 切换动画进行中，先别叠加新的切换
  let fsUnlock = null;

  function cancelFsTimer() {
    if (fsTimer) {
      clearTimeout(fsTimer);
      fsTimer = null;
    }
  }

  /** 带锁的全屏切换：动画期间不响应新的切换，并有超时兜底避免锁死 */
  function switchFullScreen(target) {
    if (win.isDestroyed() || fsAnimating) return false;
    if (win.isFullScreen() === target) return false;
    fsAnimating = true;
    win.setFullScreen(target);
    if (fsUnlock) clearTimeout(fsUnlock);
    fsUnlock = setTimeout(() => {
      fsAnimating = false;
      fsUnlock = null;
    }, 1000);
    return true;
  }

  // 平台游玩时会用 Pointer Lock 接管鼠标，但它只捕获事件、隐藏光标，
  // 并不限制光标的物理位置：多屏下指针照样能滑到副屏，一按就丢焦点。
  // 所以不管锁没锁，只要全屏且聚焦就得把光标框在窗口里。
  let pointerLocked = false;
  // 用户是按 Alt 走的（可能马上切回来），切回来时要补一次指针锁定
  let refocusPending = false;
  win.on('focus', () => {
    if (settings.muteInactive) {
      wc.setAudioMuted(false);
      wc.send('cp:muted', false);
    }
    ctx.setWinFrameRate(win, true);
    // 全屏窗口重新拿回焦点时，把鼠标锁回画面内
    if (win.isFullScreen()) ctx.clipCursor(win);
    ctx.updateTrayMenu();
    ctx.notifyRunningChanged();

    // 焦点回来了，取消还没执行的退全屏
    cancelFsTimer();
    if (!fullscreenSuspended) return;
    if (win.isDestroyed() || win.isFullScreen()) return;
    if (switchFullScreen(true)) fullscreenSuspended = false;
  });

  win.on('blur', () => {
    // 失焦立刻放开光标，别把鼠标锁在一个后台窗口上
    ctx.releaseCursor();
    // 全屏游玩时失焦，不管怎么走的（Alt+Tab、点别的窗口），
    // 切回来都要补一次锁定：客户端不会自己重锁。
    if (win.isFullScreen()) refocusPending = true;
    if (settings.muteInactive) {
      wc.setAudioMuted(true);
      wc.send('cp:muted', true);
    }
    ctx.setWinFrameRate(win, false);
    ctx.updateTrayMenu();
    ctx.notifyRunningChanged();

    // 最小化 / 正在关闭 / 用户关掉了「切走时退出全屏」都不折腾
    if (win.isDestroyed() || !win.isFullScreen() || win.isMinimized()) return;
    if (settings.fullscreenYield === false) return;
    cancelFsTimer();
    fsTimer = setTimeout(() => {
      fsTimer = null;
      if (win.isDestroyed() || win.isMinimized()) return;
      // 刚被页面自己的全屏请求顶上来，这时的失焦是过渡态，不算切走
      if (Date.now() - lastFsForceAt < 1800) return;
      // 700ms 后仍然没焦点，才算真的被切走了
      if (win.isFocused() || !win.isFullScreen()) return;
      fullscreenSuspended = true;
      switchFullScreen(false);
    }, 700);
  });

  win.on('enter-full-screen', () => {
    fsAnimating = false;
    // 已经进全屏了（用户自己按的 F11，或页面请求的），就没必要再留着「等恢复」的标记
    fullscreenSuspended = false;
    sendStatus({ state: 'fullscreen', value: true });
    // 等全屏动画走完、窗口尺寸定下来再裁剪，否则锁到的是动画中的矩形
    setTimeout(() => {
      if (win.isDestroyed() || !win.isFullScreen() || !win.isFocused()) return;
      ctx.clipCursor(win);
    }, 500);
  });

  // 页面里 Pointer Lock 的开关会通过 preload 报上来。
  // 不管锁没锁，只要全屏且聚焦就把光标框在窗口内，原因见上面的注释。
  // 这里要强制重发：Chromium 在锁定 / 解锁的瞬间会把裁剪清掉，
  // 而窗口没变，走普通去重会以为已经锁好了，实际早被清空。
  wc.ipc.on('cp:pointer-lock', (event, locked, failed) => {
    pointerLocked = !!locked;
    ctx.logLine('cursor', 'pointer-lock=' + pointerLocked + (failed ? ' (request failed)' : ''));
    if (!win.isDestroyed() && win.isFullScreen() && win.isFocused()) {
      ctx.clipCursor(win, true);
    } else {
      ctx.releaseCursor();
    }
  });

  // Alt 切走再切回来，指针锁定已经没了。客户端没监听 pointerlockchange，
  // 不知道自己该重新锁，画面上的鼠标事件它一概不认（点 UI 图标能用，
  // 因为那是普通 DOM 点击，而点击 UI 又会顺手触发它自己的重锁）。
  // requestPointerLock 要用户手势，所以切回来时由主进程带着手势补一次。
  win.on('focus', () => {
    if (!refocusPending) return;
    refocusPending = false;
    setTimeout(async () => {
      if (win.isDestroyed() || !win.isFocused()) return;
      // 不能我们自己 requestPointerLock：客户端没监听 pointerlockchange，
      // 只有它自己发起锁定时才会把输入切到游玩模式。我们硬锁的结果是
      // 光标消失了、输入通道还关着，点什么都转发不出去。
      // 所以在画面正中补一次真实点击，让它走自己那套「点一下重新锁定」。
      try {
        const st = await wc.executeJavaScript(
          '({ locked: !!document.pointerLockElement, w: document.documentElement.clientWidth, h: document.documentElement.clientHeight })',
          true
        );
        if (st && st.locked) { ctx.logLine('cursor', 'refocus already locked'); return; }
        const cx = Math.round((st && st.w || 1280) / 2);
        const cy = Math.round((st && st.h || 720) / 2);
        const dbg = wc.debugger;
        if (!dbg.isAttached()) dbg.attach('1.3');
        const click = async () => {
          await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
          await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
        };
        await click();
        ctx.logLine('cursor', 'refocus click ' + cx + ',' + cy);
        // 有的客户端第一次点击只用来把窗口拉起来，200ms 后没锁上就再补一次
        setTimeout(async () => {
          try {
            const now = await wc.executeJavaScript('!!document.pointerLockElement', true);
            if (now) { ctx.logLine('cursor', 'refocus locked'); return; }
            await click();
            ctx.logLine('cursor', 'refocus click again');
          } catch (e) {}
        }, 220);
        // 不管点了几次，稍后统一看一眼锁到底落在哪个元素上：
        // 浏览器有时会把锁还给它记住的元素，跟客户端期望的不是同一个
        setTimeout(() => {
          wc.executeJavaScript(
            '(document.pointerLockElement ? document.pointerLockElement.tagName + (document.pointerLockElement.id ? "#" + document.pointerLockElement.id : "") : "none")',
            true
          ).then((v) => ctx.logLine('cursor', 'refocus lock target=' + v)).catch(() => {});
        }, 900);
      } catch (e) {
        ctx.logLine('cursor', 'refocus failed ' + (e && e.message));
      }
    }, 120);
  });

  wc.ipc.on('cp:focus-guard', (event, ok) => {
    ctx.logLine('cursor', 'focus-guard=' + (ok ? 'installed' : 'failed'));
  });

  // Alt 按下、指针锁定刚放掉的那一小段空窗里，指针是自由的，
  // 不失焦也不会自己回到窗口内，很容易溜到副屏。这里立刻把范围框住，
  // 等真正切走时由 win.on('blur') 释放。
  wc.ipc.on('cp:alt-lock', () => {
    if (win.isDestroyed() || !win.isFullScreen()) return;
    refocusPending = true;
    ctx.logLine('cursor', 'alt-lock clip');
    ctx.clipCursor(win);
  });

  wc.ipc.on('cp:probe', (event, msg) => {
    ctx.logLine('probe', String(msg));
  });

  win.on('leave-full-screen', () => {
    fsAnimating = false;
    ctx.releaseCursor();
    sendStatus({ state: 'fullscreen', value: false });
    // 如果是我们主动让位退的，用户切回来时要恢复；
    // 但退出全屏动画本身可能把窗口激活，所以延迟确认一次，避免又抖回去
    if (!fullscreenSuspended) return;
    setTimeout(() => {
      if (win.isDestroyed() || !fullscreenSuspended || fsAnimating) return;
      if (!win.isFocused()) return;
      if (switchFullScreen(true)) fullscreenSuspended = false;
    }, 450);
  });

  const record = {
    kind: 'web',
    win,
    platform,
    label,
    partition,
    instanceIndex,
    startedAt: Date.now(),
    muted: false,
    counted: false
  };

  win.on('close', () => ctx.finalizeGameSession(record));

  win.on('closed', () => {
    ctx.releaseCursor();
    // 窗口没了，挂在它身上的全屏定时器也要收掉
    cancelFsTimer();
    if (fsUnlock) {
      clearTimeout(fsUnlock);
      fsUnlock = null;
    }
    // destroy() 不会走 close，这里补一次结算（内部按 counted 去重）
    ctx.finalizeGameSession(record);
    ctx.drop(win.id);
    ctx.onClosed();
  });

  ctx.register(record);

  // 注入脚本必须早于页面内联脚本，又必须先注册完再导航。
  // 但调试命令要有渲染进程在才响应，窗口刚建好时它还睡着，
  // 所以先拿 about:blank 把它叫醒，注册完再load真正的地址。
  const guardReady = (async () => {
    try {
      await new Promise((resolve) => {
        let done = false;
        const fin = () => { if (!done) { done = true; resolve(); } };
        wc.once('did-finish-load', fin);
        win.loadURL('about:blank').catch(fin);
        setTimeout(fin, 2500);
      });
      const dbg = wc.debugger;
      dbg.attach('1.3');
      await dbg.sendCommand('Page.enable');
      await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: FOCUS_GUARD_SRC });
      ctx.logLine('cursor', 'focus-guard=armed');
    } catch (e) {
      ctx.logLine('cursor', 'focus-guard=arm failed ' + (e && e.message));
    }
  })();

  guardReady.then(() => {
    win.loadURL(platform.url).catch((err) => {
      sendStatus({ state: 'error', code: -1, desc: String(err && err.message || err), url: platform.url });
    });
  });

  ctx.hideLauncher();
  ctx.notifyRunningChanged();

  return { ok: true, winId: win.id, instanceIndex, partition };
}

module.exports = { kind: 'web', launch };
