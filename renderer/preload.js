'use strict';

// Bridge for the app's own pages. main.js also rejects IPC from any non-file:// sender.

const { contextBridge, ipcRenderer, webUtils } = require('electron');

if (location.protocol === 'file:') {
  // Lets the pages leave room for the window buttons (left on macOS, right elsewhere).
  const markPlatform = () => (document.documentElement.dataset.platform = process.platform);
  if (document.documentElement) markPlatform();
  else window.addEventListener('DOMContentLoaded', markPlatform, { once: true });
  contextBridge.exposeInMainWorld('companion', {
    getState: () => ipcRenderer.invoke('state:get'),
    onState: (callback) => ipcRenderer.on('state', (_event, state) => callback(state)),
    checkNow: () => ipcRenderer.invoke('connection:check'),
    library: (cached) => ipcRenderer.invoke('tablet:library', cached === true),
    localLibrary: () => ipcRenderer.invoke('local:library'),
    startDownload: (request) => ipcRenderer.invoke('download:start', request),
    stopDownload: () => ipcRenderer.invoke('download:stop'),
    openNote: (doc) => ipcRenderer.invoke('note:open', doc),
    cancelOpenNote: () => ipcRenderer.invoke('note:cancel'),
    readNote: (file) => ipcRenderer.invoke('note:read', file),
    localNotes: (docs) => ipcRenderer.invoke('notes:local', docs),
    saveThumbnail: (doc, image, pages) => ipcRenderer.invoke('thumbs:save', doc, image, pages),
    fetchThumbnails: (docs) => ipcRenderer.invoke('thumbs:fetch', docs),
    chooseUpload: (folder) => ipcRenderer.invoke('upload:choose', folder),
    uploadFiles: (paths, folder) => ipcRenderer.invoke('upload:files', paths, folder),
    // Dropped files: Electron no longer exposes File.path; this is the supported way.
    pathForFile: (file) => webUtils.getPathForFile(file),
    openExternally: (file) => ipcRenderer.invoke('note:external', file),
    setSkipUnchanged: (value) => ipcRenderer.invoke('settings:skip-unchanged', value),
    setFlag: (name, value) => ipcRenderer.invoke('settings:flag', name, value),
    setSyncMinutes: (minutes) => ipcRenderer.invoke('settings:sync-minutes', minutes),
    vaultEnable: (password, names, remember) => ipcRenderer.invoke('vault:enable', password, names, remember),
    vaultUnlock: (password, remember) => ipcRenderer.invoke('vault:unlock', password, remember),
    vaultDisable: (password) => ipcRenderer.invoke('vault:disable', password),
    vaultChangePassword: (current, next) => ipcRenderer.invoke('vault:change-password', current, next),
    vaultRemember: (remember) => ipcRenderer.invoke('vault:remember', remember),
    vaultRetry: () => ipcRenderer.invoke('vault:retry'),
    lockUnlock: (passcode) => ipcRenderer.invoke('lock:unlock', passcode),
    lockTouchId: () => ipcRenderer.invoke('lock:touchid'),
    lockForgot: (password) => ipcRenderer.invoke('lock:forgot', password),
    lockSet: (passcode, current) => ipcRenderer.invoke('lock:set', passcode, current),
    lockDisable: (passcode) => ipcRenderer.invoke('lock:disable', passcode),
    lockSettings: (change) => ipcRenderer.invoke('lock:settings', change),
    lockNow: () => ipcRenderer.invoke('lock:now'),
    saveTablet: (name, address) => ipcRenderer.invoke('tablets:save', name, address),
    removeTablet: (address) => ipcRenderer.invoke('tablets:remove', address),
    useTablet: (address) => ipcRenderer.invoke('tablets:use', address),
    saveTabletLog: () => ipcRenderer.invoke('tablet:log'),
    tabletThumbnails: (docs) => ipcRenderer.invoke('thumbs:tablet', docs),
    saveText: (doc, text) => ipcRenderer.invoke('text:save', doc, text),
    searchText: (query) => ipcRenderer.invoke('text:search', query),
    tags: () => ipcRenderer.invoke('tags:list'),
    noteDetails: (id) => ipcRenderer.invoke('note:details', id),
    revealNote: (id, which) => ipcRenderer.invoke('note:reveal', id, which),
    combine: (docs) => ipcRenderer.invoke('combine:start', docs),
    saveAnnotations: (request) => ipcRenderer.invoke('annotate:save', request),
    showAnnotatedCopy: () => ipcRenderer.invoke('annotate:show'),
    uploadAnnotated: (token) => ipcRenderer.invoke('annotate:upload', token),
    choosePngFolder: (name) => ipcRenderer.invoke('export:png-folder', name),
    writePngPage: (token, page, total, bytes) => ipcRenderer.invoke('export:png-page', token, page, total, bytes),
    showPngExport: (token) => ipcRenderer.invoke('export:png-show', token),
    showResult: () => ipcRenderer.invoke('result:show'),
    themes: () => ipcRenderer.invoke('themes:list'),
    setAppearance: (change) => ipcRenderer.invoke('appearance:set', change),
    welcomeDone: () => ipcRenderer.invoke('welcome:done'),
    openLink: (name) => ipcRenderer.invoke('open:link', name),
    openLicenses: () => ipcRenderer.invoke('open:licenses'),
    openChromiumLicenses: () => ipcRenderer.invoke('open:chromium-licenses'),
    testAddress: (address) => ipcRenderer.invoke('address:test', address),
    saveAddress: (address) => ipcRenderer.invoke('address:save', address),
    resetAddress: () => ipcRenderer.invoke('address:reset'),
    chooseDestination: () => ipcRenderer.invoke('destination:choose'),
    openDestination: () => ipcRenderer.invoke('destination:open'),
    setBackupsFolder: (choice) => ipcRenderer.invoke('backups:folder', choice),
  });
}
