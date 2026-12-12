const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('atlasDesktop', {
  isElectron: true,
  getDesktopPrefs: () => ipcRenderer.invoke('atlas:get-prefs'),
  setDesktopPrefs: (prefs) => ipcRenderer.invoke('atlas:set-prefs', prefs),
  createDesktopShortcut: () => ipcRenderer.invoke('atlas:create-shortcut')
});
