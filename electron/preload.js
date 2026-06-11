/**
 * Electron Preload 脚本
 *
 * 在渲染进程中暴露有限的 Node.js / Electron API，
 * 安全地桥接渲染进程和主进程。
 */

const { contextBridge } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // 获取应用版本
  getVersion: () => process.env.npm_package_version || '1.0.0',

  // 平台信息
  platform: process.platform,

  // 是否为打包版本
  isPackaged: require('electron').app.isPackaged,
})
