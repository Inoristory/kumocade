/**
 * Kumocade 平台清单
 * 主进程 (require) 与渲染进程 (script 标签) 共用同一份数据
 *
 * 说明：只保留各游戏厂商自家运营的云游戏入口。
 * 第三方聚合云游（腾讯先锋 / 网易云游戏 / 咪咕 / TapTap）与需要装客户端的
 * 云·绝区零已移除；如需加回，直接补一条同结构的数据即可。
 * avatar 指向 src/assets/avatars 下的本地头像，缺失时自动回落到 glyph 文字。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CP_PLATFORMS = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const BUILTIN_PLATFORMS = [
    {
      id: 'ys',
      name: '云·原神',
      sub: 'Genshin Impact · Cloud',
      group: '米哈游',
      url: 'https://ys.mihoyo.com/cloud/',
      accent: '#5b7fce',
      accent2: '#8f6fd0',
      glyph: '原',
      avatar: 'assets/avatars/ys.png',
      tags: ['开放世界', 'ARPG'],
      note: '无需下载完整包体，云端直进提瓦特',
    },
    {
      id: 'sr',
      name: '云·星穹铁道',
      sub: 'Honkai: Star Rail · Cloud',
      group: '米哈游',
      url: 'https://sr.mihoyo.com/cloud/',
      accent: '#6f5acd',
      accent2: '#b06ac8',
      glyph: '穹',
      avatar: 'assets/avatars/sr.png',
      tags: ['回合制', 'RPG'],
      note: '超高清画质，列车即刻发车',
    },
    {
      id: 'endfield',
      name: '云·终末地',
      sub: 'Arknights: Endfield · Cloud',
      group: '鹰角',
      url: 'https://endfield.hypergryph.com/cloud',
      accent: '#b3a02e',
      accent2: '#6a6650',
      glyph: '终',
      avatar: 'assets/avatars/endfield.png',
      tags: ['开放世界', 'RPG'],
      note: '塔卫二，鹰角通行证直进',
    },
    {
      id: 'promilia',
      name: '云·蓝色星原',
      sub: 'Azur Promilia · Cloud',
      group: '蛮啾',
      url: 'https://azurpromilia.manjuu.com/cloudgame',
      accent: '#3f86c9',
      accent2: '#7f6fd0',
      glyph: '蓝',
      avatar: 'assets/avatars/promilia.png',
      tags: ['开放世界', '星宠'],
      note: '不卡不慢，打开就玩',
    },
    {
      id: 'mc',
      name: '云·鸣潮',
      sub: 'Wuthering Waves · Cloud',
      group: '库洛',
      url: 'https://mc.kurogames.com/cloud/index.html',
      accent: '#33a89a',
      accent2: '#3a7fc4',
      glyph: '潮',
      avatar: 'assets/avatars/mc.png',
      tags: ['开放世界', '动作'],
      note: '漂泊者，无需下载即刻启程',
    },
    {
      id: 'yh',
      name: '云·异环',
      sub: 'Neverness to Everness · Cloud',
      group: '完美世界',
      url: 'https://yh.wanmei.com/cloud/index.html',
      accent: '#3ec9c0',
      accent2: '#e2548a',
      glyph: '异',
      avatar: 'assets/avatars/yh.png',
      tags: ['超自然', '都市开放世界'],
      note: '无需下载，即刻出发海特洛市',
    }
  ];

  /** 快速入口（启动器空状态 / 引导页使用） */
  const QUICK_TIPS = [
    { key: 'F11', desc: '切换全屏（由本客户端接管，不触发浏览器全屏）' },
    { key: 'Ctrl+Shift+Tab', desc: '呼出顶部控制条 / 返回启动器' },
    { key: 'Ctrl+Shift+B', desc: '重新聚焦游戏画面（解决输入法吃键）' },
    { key: 'Ctrl+Shift+R', desc: '强制刷新当前云游戏页面' },
    { key: 'F12', desc: '打开开发者工具（排查黑屏 / 串流失败）' }
  ];

  const GROUPS = ['全部', '米哈游', '鹰角', '蛮啾', '库洛', '完美世界', '最近玩过', '自定义'];

  return { BUILTIN_PLATFORMS, QUICK_TIPS, GROUPS };
});
