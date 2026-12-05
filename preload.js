'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kumocade', {
  version: '1.1.0',

  // 平台
  platforms: () => ipcRenderer.invoke('cp:platforms'),
  launch: (id, options) => ipcRenderer.invoke('cp:launch', id, options || {}),
  savePlatform: (p) => ipcRenderer.invoke('cp:platform:save', p),
  removePlatform: (id) => ipcRenderer.invoke('cp:platform:remove', id),

  // 多开：运行中的实例
  running: () => ipcRenderer.invoke('cp:running'),
  focusGame: (winId) => ipcRenderer.invoke('cp:game:focus', winId),
  muteGame: (winId, muted) => ipcRenderer.invoke('cp:game:mute', winId, muted),
  closeGame: (winId) => ipcRenderer.invoke('cp:game:close', winId),
  toggleGameFullscreen: (winId) => ipcRenderer.invoke('cp:game:fullscreen', winId),
  onRunningChanged: (cb) => {
    ipcRenderer.on('cp:running-changed', (e, data) => cb(data));
  },

  // 外部 PC 客户端探测（云·绝区零等）
  detectExternal: (platformId) => ipcRenderer.invoke('cp:external:detect', platformId),

  // 设置
  getSettings: () => ipcRenderer.invoke('cp:settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('cp:settings:set', patch),

  // 网页缓存
  cacheInfo: () => ipcRenderer.invoke('cp:cache:info'),
  clearCache: () => ipcRenderer.invoke('cp:cache:clear'),

  // 窗口
  minimize: () => ipcRenderer.send('cp:window', 'minimize'),
  maximize: () => ipcRenderer.send('cp:window', 'maximize'),
  close: () => ipcRenderer.send('cp:window', 'close'),

  // 外部链接
  openExternal: (url) => ipcRenderer.invoke('cp:open-external', url)
});
