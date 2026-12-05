'use strict';

/**
 * 多开自检
 * 用法：electron . --multitest
 * 验证：
 *   1. 同一平台能开多个实例
 *   2. 每个实例的 session 分区互相独立
 *   3. 运行中列表能被启动器读到
 *   4. 启动器的「正在运行」面板正常渲染
 */

const path = require('path');
const fs = require('fs');

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function multitest({ app, launchPlatform, gameWindows, showLauncher, getLauncher, getSettings }) {
  const out = [];
  const log = (ok, name, detail) => {
    out.push({ ok, name, detail });
    console.log(`[multitest] ${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail || ''}`);
  };

  const demoUrl = 'file:///' + path.join(__dirname, '..', 'test', 'demo.html').replace(/\\/g, '/');

  const A = { id: 'mt-a', name: '测试平台 A', url: demoUrl, accent: '#4d7cfe', accent2: '#9d6bff', glyph: '甲' };
  const B = { id: 'mt-b', name: '测试平台 B', url: demoUrl, accent: '#ff6b6b', accent2: '#ffa94d', glyph: '乙' };

  // 1) 同一平台开两个实例
  const r1 = launchPlatform(A);
  await delay(2800);
  const r2 = launchPlatform(A, { newInstance: true });
  await delay(2800);

  log(!!r1.ok && !!r2.ok, '同一平台连续启动两次均成功', `r1=${r1.ok} r2=${r2.ok}`);
  log(r2.instanceIndex === 1, '第二个实例序号为 1', 'instanceIndex=' + r2.instanceIndex);
  log(r1.partition !== r2.partition, '两个实例使用独立 session', `${r1.partition} / ${r2.partition}`);

  // 2) 再开一个别的平台
  const r3 = launchPlatform(B);
  await delay(2500);
  log(!!r3.ok, '不同平台可以并存', 'size=' + gameWindows.size);

  const alive = [...gameWindows.values()].filter((s) => !s.win.isDestroyed());
  log(alive.length === 3, '同时存在 3 个游戏窗口', 'alive=' + alive.length);

  const labels = alive.map((s) => s.label);
  log(labels.includes('测试平台 A #2'), '第二个实例有独立标题', labels.join(' | '));

  // 3) 静音开关
  const first = alive[0];
  first.win.webContents.setAudioMuted(true);
  log(first.win.webContents.isAudioMuted(), '单窗口静音可用', 'muted=true');
  first.win.webContents.setAudioMuted(false);

  // 4) 回到启动器截图（输出到 userData，asar 内不可写）
  showLauncher();
  await delay(1500);

  const outDir = path.join(app.getPath('userData'), 'kumocade-test');
  try {
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  } catch (e) {}

  const lw = getLauncher();
  if (lw && !lw.isDestroyed()) {
    try {
      const img = await lw.webContents.capturePage();
      fs.writeFileSync(path.join(outDir, 'multi.png'), img.toPNG());
      log(true, '启动器截图已保存', path.join(outDir, 'multi.png'));
    } catch (e) {
      log(false, '启动器截图失败', e.message);
    }
  }

  // 5) 实例上限：已有 3 个，第 4 个放行，第 5 个必须被拦
  const limit = (getSettings && getSettings().maxInstances) || 4;
  const r4 = launchPlatform(B, { newInstance: true });
  await delay(2600);
  log(!!r4.ok, '第 4 个实例可以启动', 'limit=' + limit);

  const C = { id: 'mt-c', name: '测试平台 C', url: demoUrl, accent: '#845ef7', accent2: '#5c7cfa', glyph: '丙' };
  const r5 = launchPlatform(C);
  await delay(400);
  log(
    !r5.ok && /最多同时运行/.test(r5.error || ''),
    '超过上限被拦截',
    r5.ok ? 'ok=true（漏拦）' : r5.error
  );

  const passed = out.filter((r) => r.ok).length;
  console.log(`[multitest] 完成，通过 ${passed}/${out.length}`);

  try {
    fs.writeFileSync(
      path.join(outDir, 'multitest.json'),
      JSON.stringify({ pass: passed === out.length, results: out }, null, 2)
    );
  } catch (e) {}

  await delay(300);
  app.quit();
};
