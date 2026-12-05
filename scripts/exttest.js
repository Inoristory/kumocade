'use strict';

/**
 * external 模块自检
 *
 * 覆盖：启动 → 进程存活 → 运行快照 → 重复启动复用 → 关闭 → 进程消失
 * 结果写入 %APPDATA%\Kumocade\kumocade-test\exttest.json
 */

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

function pidAlive(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve(false);
    execFile(
      'tasklist',
      ['/FI', 'PID eq ' + pid, '/NH'],
      { windowsHide: true, timeout: 8000 },
      (err, stdout) => resolve(!err && String(stdout || '').includes(String(pid)))
    );
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = async function exttest(ctx) {
  const { app, launchPlatform, gameWindows, runningSnapshot, shutdownSession, getPlatforms } = ctx;
  const outDir = path.join(app.getPath('userData'), 'kumocade-test');
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  const push = (name, ok, detail) => {
    results.push({ name, ok: !!ok, detail });
    console.log((ok ? 'PASS ' : 'FAIL ') + name, detail === undefined ? '' : JSON.stringify(detail));
  };

  // 云·绝区零已下线，当前清单里可能没有任何 external 平台；
  // 保留这套自检，谁把外部程序平台加回来就能直接跑。
  const all = (typeof getPlatforms === 'function' ? getPlatforms() : []) || [];
  const target = all.find((p) => p.kind === 'external');
  if (!target) {
    push('跳过：当前没有 kind=external 的平台', true, { platforms: all.map((p) => p.id) });
    const passed = results.filter((r) => r.ok).length;
    fs.writeFileSync(
      path.join(outDir, 'exttest.json'),
      JSON.stringify({ passed, total: results.length, skipped: true, results }, null, 2),
      'utf8'
    );
    console.log('[exttest] 跳过（无 external 平台）');
    await sleep(400);
    app.quit();
    return;
  }

  const pid = target.id;
  let launched = null;

  try {
    // 1. 启动
    launched = launchPlatform(pid, {});
    push('启动返回 ok', launched && launched.ok, launched);
    push('类型为 external', launched && launched.kind === 'external', launched && launched.kind);
    push('拿到 pid', !!(launched && launched.pid), launched && launched.pid);

    if (!launched || !launched.ok) throw new Error('启动失败，后续步骤跳过');

    // 2. 进程存活
    await sleep(6000);
    const alive = await pidAlive(launched.pid);
    push('6 秒后进程仍存活', alive, { pid: launched.pid });

    // 3. 运行快照
    const snap = runningSnapshot();
    const item = snap.find((s) => s.platformId === pid);
    push('运行快照包含该实例', !!item, item);
    push('快照 kind 正确', item && item.kind === 'external', item && item.kind);

    // 4. 重复启动应复用
    const again = launchPlatform(pid, {});
    push('重复启动复用已有实例', again && again.reused === true, again);

    // 4.5 运行中截图（启动器 + 运行面板）
    if (ctx.getLauncher) {
      const win = ctx.getLauncher();
      if (win && !win.isDestroyed()) {
        win.show();
        await sleep(1200);
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(outDir, 'exttest-running.png'), img.toPNG());
        push('运行中截图已保存', true, path.join(outDir, 'exttest-running.png'));
      }
    }

    // 5. 关闭
    const st = [...gameWindows.values()].find((s) => s.platform && s.platform.id === pid);
    push('能在实例表里找到', !!st, st && st.id);
    if (st) shutdownSession(st);

    await sleep(4000);
    const stillAlive = await pidAlive(launched.pid);
    push('关闭后进程已结束', !stillAlive, { pid: launched.pid });

    const left = runningSnapshot().filter((s) => s.platformId === pid).length;
    push('运行列表已清空', left === 0, { left });

    // 6. 截图
    if (ctx.getLauncher) {
      const win = ctx.getLauncher();
      if (win && !win.isDestroyed()) {
        win.show();
        await sleep(900);
        const img = await win.webContents.capturePage();
        fs.writeFileSync(path.join(outDir, 'exttest.png'), img.toPNG());
      }
    }
  } catch (err) {
    push('异常', false, String(err && err.message || err));
  } finally {
    // 兜底：通道里还有外部实例就一并收掉
    for (const st of [...gameWindows.values()]) {
      if (st.kind === 'external' && !st.exited) shutdownSession(st);
    }

    const passed = results.filter((r) => r.ok).length;
    fs.writeFileSync(
      path.join(outDir, 'exttest.json'),
      JSON.stringify({ passed, total: results.length, results }, null, 2),
      'utf8'
    );
    console.log(`[exttest] ${passed}/${results.length}`);

    await sleep(600);
    app.quit();
  }
};
