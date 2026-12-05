'use strict';

/**
 * 输入网关自检
 * 用法：electron . --selftest --open=<url>
 * 验证：
 *   1. Ctrl+W 是否被拦截（窗口未被关闭、页面未收到）
 *   2. F11 是否能切换窗口全屏
 *   3. 普通游戏按键（W/A/S/D）是否能正常到达页面
 *   4. Ctrl+Shift+B 释放焦点是否可用
 */

const path = require('path');
const fs = require('fs');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function press(wc, keyCode, modifiers = []) {
  wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  wc.sendInputEvent({ type: 'char', keyCode, modifiers });
  wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
}

module.exports = async function selftest({ app, launchPlatform, gameWindows }) {
  const out = [];
  const log = (ok, name, detail) => {
    out.push({ ok, name, detail });
    console.log(`[selftest] ${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail || ''}`);
  };

  const target = (process.argv.find((a) => a.startsWith('--open=')) || '').slice('--open='.length);
  const url = target || ('file:///' + path.join(__dirname, '..', 'test', 'demo.html').replace(/\\/g, '/'));

  launchPlatform({ id: 'selftest', name: '自检', url, accent: '#4d7cfe', accent2: '#9d6bff' });
  await delay(4500);

  const st = [...gameWindows.values()].pop();
  if (!st || st.win.isDestroyed()) {
    log(false, '打开测试窗口', '窗口未创建');
    return finish(false);
  }

  const win = st.win;
  const wc = win.webContents;
  win.focus();

  // 清空记录
  await wc.executeJavaScript('window.__keys = []; true').catch(() => {});

  // 1. Ctrl+W
  press(wc, 'W', ['control']);
  await delay(600);
  const alive = !win.isDestroyed();
  const keys = await wc.executeJavaScript('window.__keys || []').catch(() => []);
  const gotCtrlW = keys.some((k) => String(k.key).toLowerCase() === 'w' && k.ctrl);
  log(alive, 'Ctrl+W 未关闭窗口', alive ? '窗口存活' : '窗口被关闭');
  log(!gotCtrlW, 'Ctrl+W 未透传到页面', gotCtrlW ? '页面收到 Ctrl+W' : '已拦截至主进程');

  // 2. F11 全屏切换
  const before = win.isFullScreen();
  press(wc, 'F11');
  await delay(900);
  const after = win.isFullScreen();
  log(before !== after, 'F11 切换窗口全屏', `${before} → ${after}`);
  press(wc, 'F11');
  await delay(900);

  // 3. 普通按键透传
  await wc.executeJavaScript('window.__keys = []; true').catch(() => {});
  press(wc, 'W');
  press(wc, 'A');
  press(wc, 'S');
  press(wc, 'D');
  await delay(500);
  const keys2 = await wc.executeJavaScript('window.__keys || []').catch(() => []);
  const wasd = ['w', 'a', 's', 'd'].every((ch) =>
    keys2.some((k) => String(k.key).toLowerCase() === ch)
  );
  log(wasd, 'WASD 正常到达页面', JSON.stringify(keys2.map((k) => k.key)));

  // 4. Ctrl+Shift+B 焦点释放
  press(wc, 'B', ['control', 'shift']);
  await delay(500);
  log(!win.isDestroyed(), 'Ctrl+Shift+B 无副作用', '窗口存活');

  // 5. 音量钩子注入到主世界（音量条依赖它）
  const volReady = await wc.executeJavaScript('!!(window.__cpVolReady && window.__cpSetVolume)').catch(() => false);
  log(volReady, '音量钩子已注入', volReady ? '__cpSetVolume 可用' : '未注入，音量只能静音');

  // 6. 带 beforeunload 的页面必须能被 Alt+F4 关掉
  //    云游戏页面普遍挂了防误关钩子，不做处理时 Electron 会静默取消关闭
  await wc.executeJavaScript(`
    window.addEventListener('beforeunload', (e) => {
      e.preventDefault();
      e.returnValue = '确定离开？';
      return '确定离开？';
    });
    true
  `).catch(() => {});

  await delay(300);
  press(wc, 'F4', ['alt']);
  await delay(1500);
  const closed = win.isDestroyed();
  log(closed, 'Alt+F4 关闭带 beforeunload 的页面', closed ? '窗口已关闭' : '窗口仍在，退出被页面拦下');
  if (!closed) {
    try { win.destroy(); } catch (e) {}
  }

  return finish(true);

  async function finish(pass) {
    const summary = {
      time: new Date().toISOString(),
      pass,
      results: out
    };
    try {
      const dir = path.join(app.getPath('userData'), 'kumocade-test');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'selftest.json'), JSON.stringify(summary, null, 2));
    } catch (e) {}
    console.log('[selftest] 完成，通过 ' + out.filter((r) => r.ok).length + '/' + out.length);
    await delay(300);
    app.quit();
  }
};
