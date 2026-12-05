# Kumocade

[![Release](https://img.shields.io/github/v/release/Inoristory/kumocade?style=flat-square&color=2f6d5e)](https://github.com/Inoristory/kumocade/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011%20x64-0078D4?style=flat-square)](#下载)
[![Electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white)](#技术实现)
[![License](https://img.shields.io/badge/license-MIT-3c8c7a?style=flat-square)](LICENSE)

> 云之街机厅 —— 为二次元云游戏打造的 Windows 桌面启动器。

Kumocade 把各家厂商的网页版云游戏收进同一个启动器，并在 Electron 层接管浏览器本身那些破坏体验的行为——快捷键劫持、标签页降频、误触刷新、鼠标锁不住——让网页云游戏跑起来接近原生客户端。

![启动器主界面](docs/screenshot-launcher.png)

## 目录

- [特性](#特性)
- [界面](#界面)
- [下载](#下载)
- [从源码运行](#从源码运行)
- [支持平台](#支持平台)
- [多开](#多开)
- [快捷键](#快捷键)
- [设置](#设置)
- [技术实现](#技术实现)
- [常见问题](#常见问题)
- [开发](#开发)
- [项目结构](#项目结构)
- [已知限制](#已知限制)
- [许可证](#许可证)

## 特性

- **输入网关** — 主进程 `before-input-event` 拦截 `Ctrl+W` / `F5` / `Ctrl+R` / `Alt+←`，按键根本不进页面，误触不掉线、不丢进度
- **窗口级全屏** — `F11` 切换的是窗口全屏而非 HTML 全屏，`Esc` 归还给游戏，不再一键退出串流
- **后台不降频** — 关闭 Chromium 的遮挡检测与后台节流，Alt+Tab 出去串流照常，回来不掉帧
- **会话隔离** — 每个平台独立 `persistent` 分区，登录态各存各的，不会串号或反复要求重登
- **多开** — 同一平台可开多个独立登录实例，也可以开共享 cookies 的镜像窗口
- **悬浮控制条** — 鼠标碰屏幕顶边呼出，全屏 / 静音 / 刷新 / 时长 / 返回一应俱全，不占游戏画面
- **游玩统计** — 累计时长、最近游玩、平台分布，卡片上一眼可见
- **双主题** — 纸感米白与墨绿暗色，可按时间自动、跟随系统或手动切换

## 界面

**暗色主题** — 同一套布局换一套 CSS 变量，主界面、设置抽屉、运行面板同步切换。

![暗色主题](docs/screenshot-dark.png)

**设置面板** — 影响手感与稳定性的开关集中在这里，常用项与高级项分两层。

![设置面板](docs/screenshot-settings.png)

**游戏内控制条** — 鼠标碰顶边呼出，不遮挡画面。

![控制条](docs/screenshot-hud.png)

**窗口模式** — 退出全屏后自动补一条标题栏，可拖动、最小化、关闭。

![窗口模式](docs/screenshot-windowed.png)

**真机效果** — 云·原神在客户端内正常加载，登录框、导航与串流页均可用。

![云·原神](docs/screenshot-genshin.png)

## 下载

从 [Releases](https://github.com/Inoristory/kumocade/releases) 获取最新版本：

| 文件 | 体积 | 说明 |
| --- | --- | --- |
| `Kumocade Setup x.y.z.exe` | ~72 MB | 安装版，可选安装目录，创建桌面快捷方式（推荐） |
| `Kumocade-x.y.z-win.zip` | ~97 MB | 绿色版，解压即用，不写注册表 |

**系统要求**：Windows 10 / 11 x64。

安装包未做代码签名，首次运行 SmartScreen 可能提示「未知发布者」，点「更多信息 → 仍要运行」即可。

## 从源码运行

需要 Node.js 18+。

```bash
npm install
npm start
```

也可以直接双击 `启动 Kumocade.bat`，首次会自动安装依赖。

## 支持平台

只收录各厂商自营的云游戏入口，第三方聚合平台与需要另装客户端的版本不在内置清单内。

| 平台 | 入口 | 分组 |
| --- | --- | --- |
| 云·原神 | `ys.mihoyo.com/cloud` | 米哈游 |
| 云·星穹铁道 | `sr.mihoyo.com/cloud` | 米哈游 |
| 云·终末地 | `endfield.hypergryph.com/cloud` | 鹰角 |
| 云·蓝色星原 | `azurpromilia.manjuu.com/cloudgame` | 蛮啾 |
| 云·鸣潮 | `mc.kurogames.com/cloud` | 库洛 |
| 云·异环 | `yh.wanmei.com/cloud` | 完美世界 |

平台地址若因官方改版失效，有两种改法：左下角**添加自定义平台**填名称与网址；或在卡片上**右键**复制成可编辑的副本。内置清单位于 `src/platforms.js`。

## 多开

云游戏最实用的用法之一：一个号打本、一个号挂机、一个号看剧情。

- **同平台多实例** — `Ctrl` + 点击卡片，或右键「新开一个实例（独立登录）」。每个实例有独立会话分区（`persist:cp-ys`、`persist:cp-ys-2`…），可登不同账号，互不顶号
- **跨平台并存** — 直接点即可，本身就是独立窗口
- **共享登录** — 右键「新开一个实例（共用登录）」，两个窗口共享 cookies，适合同一账号多端
- **快速切回** — 顶部「正在运行」面板点一下切换；游戏内也可用控制条的切换按钮
- **声音隔离** — 默认「非当前窗口自动静音」，切到哪个窗口哪个才出声
- **托盘常驻** — 启动器收起后托盘图标保留，右键可查看所有运行中的实例

> 同一账号在两个实例同时串流，平台侧通常会以「已在其他设备游玩」踢掉前一个。要真正多开请使用不同账号。

## 快捷键

| 按键 | 作用 |
| --- | --- |
| `F11` | 切换全屏（窗口级，不触发浏览器全屏） |
| `Ctrl+Shift+Tab` | 呼出 / 收起顶部控制条 |
| `Ctrl+Shift+B` | 释放输入焦点（解决中文输入法吃键） |
| `Ctrl+Shift+R` | 强制刷新当前云游戏页面 |
| `Ctrl+Shift+Q` | 关闭当前游戏，返回启动器 |
| `Alt+F4` | 关闭当前游戏（等同控制条最右侧 ✕） |
| `Ctrl+Alt+Q` | 强制结束当前游戏，页面卡死时使用 |
| `F12` | 开发者工具（可在设置中关闭） |
| 鼠标移至屏幕顶边 | 呼出控制条 |
| `Ctrl` + 点击卡片 | 同一平台再开一个实例 |

控制条按钮依次为：全屏、切换窗口、音量、刷新、本次时长、返回启动器、关闭。

「返回启动器」只把游戏窗口最小化，**串流不中断**；要真正结束请用 ✕ 或 `Ctrl+Shift+Q`。音量按钮展开后，喇叭图标开关声音，滑块调整音量，每个平台独立记忆。

## 设置

面板分「常用」与「高级」两层。

**游戏体验** — 启动即全屏、切走时退出全屏、游戏时阻止息屏、允许开发者工具、开游戏后启动器行为（收进托盘 / 最小化 / 保持显示）

**外观** — 主题可选按时间自动（6:00–18:00 亮色）、亮色、暗色、跟随系统；标题栏右上角可一键手动切换，手动切换后不再跟随时间，选回「按时间自动」恢复

**多开** — 非当前窗口自动静音、性能模式（省电 / 均衡 / 画质）、同时运行上限（2 / 3 / 4 / 6，默认 4）、关闭时收进托盘

**高级**（默认折叠）— 过滤虚拟网卡（WebRTC 只挑公网网卡，装了 VMware / Docker / VPN 时首次连接更快）、代理（直连 / 跟随系统 / 手动，切换后对已开窗口立即生效）、硬件加速、自定义 User-Agent

浏览器快捷键拦截固定开启，这是启动器存在的前提；窗口置顶能力已彻底移除。

**维护** — 网页缓存显示各平台分区占用，点「清理」只清 HTTP 缓存，登录态与本地存储保留；「打开配置目录」直达 `%APPDATA%\Kumocade`

## 技术实现

**进程模型**

```
main.js                    主进程：窗口管理、输入网关、会话权限、生命周期
├── 启动器窗口              src/index.html + renderer.js
└── 游戏窗口 × N            src/modules/web.js
      └── game-preload.js   HUD、加载/错误页、鼠标守卫
```

**关键实现**

| 浏览器层问题 | 处理方式 |
| --- | --- |
| `Ctrl+W` 关闭标签页 | 主进程 `before-input-event` 拦截，按键不进页面 |
| `F5` / `Ctrl+R` 误刷新 | 一并拦截，仅保留 `Ctrl+Shift+R` 主动刷新 |
| `Alt+←` 触发后退 | 拦截 |
| `F11` 浏览器全屏、`Esc` 退出 | 改为窗口级全屏，`Esc` 交给游戏处理 |
| 后台标签页降频断流 | 关闭 `CalculateNativeWinOcclusion` 与后台节流 |
| 鼠标锁不住 | 放开 `pointerLock` / `keyboardLock` 权限 |
| 账号串号 | 每平台独立 `persistent` 分区 |
| 提示「请使用 Chrome」 | 干净 Chrome UA，不带 Electron 指纹 |

**性能数据**（实测对比）

| 指标 | 单文件便携版 1.5.2 | 安装版 1.6.2 |
| --- | --- | --- |
| 冷启动到窗口出现 | 14247 ms | 705–738 ms |
| 启动后内存合计 | 425.9 MB | 403.7 MB |
| 安装后磁盘占用 | 269 MB | 229.6 MB |
| Chromium 语言包 | 55 个 / 40.25 MB | 2 个 / 0.94 MB |
| 分发文件 | 71.68 MB | 71.90 MB / 97.34 MB |

单文件便携版是 7z 自解压包，每次启动需解压约 270 MB 到临时目录，因此冷启动超过 14 秒。安装版与绿色版直接运行 `Kumocade.exe`，冷启动约 0.8 秒。安装包体积没有明显下降，是因为 Electron 二进制本身压缩率有限，优化的是安装后的磁盘占用。

**错误处理** — 主进程未捕获异常写入 `%APPDATA%\Kumocade\crash.log`（保留最近 200 条），进程保持存活。遇到「点了图标没反应」先查此文件。

**配置** — `%APPDATA%\Kumocade\kumocade.config.json`；窗口状态 `kumocade.window.json`；会话分区 `Partitions\`。旧配置的 `frameRate` + `dropBackgroundFps` 会在首次启动时自动折算为性能模式。

## 常见问题

**进去黑屏 / 一直转圈**
按 `F12` 查看 Console。多数是到串流节点的链路问题或平台维护，也可能是显卡驱动过旧，可尝试关闭硬件加速。

**键盘没反应，尤其 WASD**
中文输入法吃键。按 `Ctrl+Shift+B` 释放焦点，或进游戏前切到英文输入法。这是 Chromium 层行为，应用侧无法彻底屏蔽。

**鼠标视角乱飞 / 锁不住**
先把鼠标点进游戏画面，再点控制条「刷新」重进一次。FPS 类游戏需在游戏内开启指针锁定。

**`Win` 键、`Alt+Tab` 仍被系统响应**
这些是系统级快捷键，普通应用无法拦截。可用 PowerToys 的 Keyboard Manager 重映射，或开启游戏的专注模式。

**延迟高**
取决于到串流节点的物理距离与本地网络。优先有线连接、关闭后台下载；在平台设置里把画质从 2K 降到 1080P 通常改善明显。

**登录弹窗打不开**
第三方登录（QQ / 微信 / 米游社）以子窗口形式打开，已做同样的输入接管。若被拦截，检查是否安装了广告拦截类软件。

## 开发

### 扩展：外部客户端平台

`src/modules/external.js` 保留了「探测路径 → 拉起进程 → 登记实例 → 进程树回收」的托管能力。云·绝区零曾内置，v1.5.0 起移出清单，模块本身仍然可用。要把必须安装客户端的平台加回清单，在 `src/platforms.js` 里补一条 `kind: 'external'` 数据：

```js
{
  id: 'zzz',
  name: '云·绝区零',
  kind: 'external',
  exePath: '%LOCALAPPDATA%\\Programs\\miHoYo\\ZenlessZoneZeroCloud\\Zenless Zone Zero Cloud.exe',
  exeName: 'Zenless Zone Zero Cloud.exe',
  registryName: '云·绝区零',
  windowTitle: '云·绝区零',
  downloadUrl: 'https://mhyy.mihoyo.com/'
  // name / group / accent / glyph 照常填写
}
```

模块会依次探测安装位置（配置缓存 → 候选路径 → 注册表 `InstallLocation`），启动后登记为运行实例（带 `PC` 角标），重复点击把已有窗口切到前台，关闭时 `taskkill /PID <pid> /T /F` 连同子进程一起回收。客户端装在非默认目录时，右键卡片选「重新检测客户端位置」，或把路径写入配置文件的 `externalPaths`。

### 自检

修改输入逻辑或多开逻辑后运行自动化验证：

```bash
# 输入网关：Ctrl+W 拦截、F11 全屏切换、WASD 传递
node_modules\electron\dist\electron.exe . --selftest

# 多开：同平台多实例、会话隔离、静音、运行列表
node_modules\electron\dist\electron.exe . --multitest

# 外部客户端模块（无 external 平台时自动跳过）
node_modules\electron\dist\electron.exe . --exttest
```

结果（JSON + 截图）写入 `%APPDATA%\Kumocade\kumocade-test\`，自检使用独立的 `Kumocade-test` 配置目录，不覆盖日常配置。

### 打包

```bash
# 安装包 + 绿色 zip，输出到 dist/
npm run build

# 免安装目录版，输出 dist/win-unpacked/Kumocade.exe
npx electron-builder --win dir

# 单文件便携版（启动需解压，不推荐）
npm run portable
```

> **已知问题**：在开启 Windows Defender 实时防护的机器上，首次打包时 `rcedit` 会因 exe 被扫描锁定而报 `Unable to commit changes`。处理方式：等待约 15 秒后手动执行 rcedit 写入版本信息与图标，再用 `--prepackaged dist\win-unpacked` 完成打包。

图标源文件为 `build/icon-source.png`，修改后运行 `node scripts\make-ico.js` 重新生成 `icon.ico`。

## 项目结构

```
云游戏/
├── main.js               主进程：窗口、快捷键网关、会话权限、生命周期
├── preload.js            启动器桥接
├── game-preload.js       游戏页 HUD、加载/错误页、鼠标守卫
├── src/
│   ├── index.html        启动器界面
│   ├── styles.css        纸感双主题
│   ├── renderer.js       卡片渲染、统计、设置、平台管理
│   ├── platforms.js      内置平台清单（主/渲染共用）
│   ├── modules/
│   │   ├── web.js        网页实例：窗口 / 分区 / 静音 / 帧率 / 加载状态
│   │   └── external.js   外部程序：探测 / 启动 / 进程树回收
│   └── assets/
│       ├── banner.jpg    顶部横幅插画
│       └── avatars/      平台图标（App Store 官方原图，192px 圆角方形）
├── scripts/
│   ├── selftest.js       输入网关自检
│   ├── multitest.js      多开自检
│   ├── exttest.js        外部客户端自检
│   └── make-ico.js       PNG → ICO
├── test/demo.html        本地调试页（验证全屏 / 指针锁定 / HUD）
├── build/                图标资源
└── 启动 Kumocade.bat
```

## 已知限制

- 系统级快捷键（`Win`、`Alt+Tab`、`Ctrl+Shift+Esc`）无法拦截
- 中文输入法吃键是 Chromium 层行为，只能通过释放焦点缓解
- 云游戏画质与延迟取决于平台侧，客户端优化的是输入、窗口与会话层
- 本项目只提供容器，不代理、不修改任何平台的串流数据；各平台服务条款、账号与付费以官方为准

## 许可证

[MIT](LICENSE)
