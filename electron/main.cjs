const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage } = require('electron');

const ROOT_DIR = path.resolve(__dirname, '..');
const ICON_ICO = path.join(ROOT_DIR, 'public', 'assets', 'atlas-icon.ico');
const ICON_PNG = path.join(ROOT_DIR, 'public', 'assets', 'atlas-icon.png');

let mainWindow = null;
let tray = null;
let atlasRuntime = null;
let isQuitting = false;

function prefsPath() {
  return path.join(app.getPath('userData'), 'desktop-prefs.json');
}

function loadDesktopPrefs() {
  try {
    if (fs.existsSync(prefsPath())) {
      const parsed = JSON.parse(fs.readFileSync(prefsPath(), 'utf-8'));
      return {
        openAtLogin: Boolean(parsed.openAtLogin),
        minimizeToTray: parsed.minimizeToTray !== false
      };
    }
  } catch {}
  return { openAtLogin: false, minimizeToTray: true };
}

function saveDesktopPrefs(prefs) {
  const next = {
    openAtLogin: Boolean(prefs?.openAtLogin),
    minimizeToTray: Boolean(prefs?.minimizeToTray)
  };
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify(next, null, 2), 'utf-8');
  } catch {}
  try {
    app.setLoginItemSettings({
      openAtLogin: next.openAtLogin,
      path: process.execPath,
      args: [path.join(ROOT_DIR, 'electron', 'main.cjs')]
    });
  } catch {}
  return next;
}

function createDesktopShortcut() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Shortcuts supported on Windows only' };
  }
  const desktopDir = app.getPath('desktop');
  const linkPath = path.join(desktopDir, 'Atlas.lnk');
  const ok = shell.writeShortcutLink(linkPath, 'create', {
    target: process.execPath,
    args: `"${path.join(ROOT_DIR, 'electron', 'main.cjs')}"`,
    cwd: ROOT_DIR,
    icon: ICON_ICO,
    iconIndex: 0,
    description: 'Atlas Personal Manager & Second Brain'
  });
  return ok ? { ok: true, path: linkPath } : { ok: false, error: 'Failed to write shortcut' };
}

function setupTray() {
  if (tray) return;
  const img = fs.existsSync(ICON_PNG)
    ? nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('Atlas Personal Manager');

  const showWindow = () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Atlas', click: showWindow },
    { type: 'separator' },
    {
      label: 'Quit Atlas',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]));

  tray.on('double-click', showWindow);
  tray.on('click', showWindow);
}

function isAllowedAppUrl(rawUrl, baseOrigin) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === baseOrigin;
  } catch {
    return false;
  }
}

function createWindow(appUrl) {
  const baseOrigin = new URL(appUrl).origin;
  const iconOpt = fs.existsSync(ICON_ICO) ? ICON_ICO : (fs.existsSync(ICON_PNG) ? ICON_PNG : undefined);

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 940,
    minHeight: 620,
    title: 'Atlas — Personal Manager',
    backgroundColor: '#f4eee3',
    icon: iconOpt,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        shell.openExternal(url);
      }
    } catch {}
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url, baseOrigin)) {
      event.preventDefault();
      try {
        const u = new URL(url);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          shell.openExternal(url);
        }
      } catch {}
    }
  });

  mainWindow.on('close', (event) => {
    const prefs = loadDesktopPrefs();
    if (!isQuitting && prefs.minimizeToTray) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.loadURL(appUrl);
}

async function bootBackend() {
  const { tsImport } = await import('tsx/esm/api');
  const entryUrl = pathToFileURL(path.join(ROOT_DIR, 'src', 'index.ts')).href;
  const parentUrl = pathToFileURL(__filename).href;
  const mod = await tsImport(entryUrl, parentUrl);
  try {
    return await mod.startAtlasApp();
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      return await mod.startAtlasApp(0);
    }
    throw err;
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId('com.atlas.personalmanager');

  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    ipcMain.handle('atlas:get-prefs', () => loadDesktopPrefs());
    ipcMain.handle('atlas:set-prefs', (_evt, prefs) => saveDesktopPrefs(prefs));
    ipcMain.handle('atlas:create-shortcut', () => createDesktopShortcut());

    atlasRuntime = await bootBackend();
    setupTray();
    createWindow(atlasRuntime.url);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && atlasRuntime) {
        createWindow(atlasRuntime.url);
      } else if (mainWindow) {
        mainWindow.show();
      }
    });
  });

  app.on('window-all-closed', () => {
    const prefs = loadDesktopPrefs();
    if (!prefs.minimizeToTray || isQuitting) {
      app.quit();
    }
  });

  app.on('before-quit', async (event) => {
    isQuitting = true;
    if (atlasRuntime) {
      event.preventDefault();
      const rt = atlasRuntime;
      atlasRuntime = null;
      try {
        await rt.shutdown();
      } catch {}
      app.exit(0);
    }
  });
}
