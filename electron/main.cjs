const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Tray, Menu, ipcMain, shell, nativeImage, globalShortcut } = require('electron');

const ROOT_DIR = path.resolve(__dirname, '..');
const ICON_ICO = path.join(ROOT_DIR, 'public', 'assets', 'atlas-icon.ico');
const ICON_PNG = path.join(ROOT_DIR, 'public', 'assets', 'atlas-icon.png');
const START_HIDDEN = process.argv.includes('--background') || process.argv.includes('--hidden');

let mainWindow = null;
let tray = null;
let atlasRuntime = null;
let isQuitting = false;
let activeShortcut = 'Ctrl+Alt+A';

function prefsPath() {
  return path.join(app.getPath('userData'), 'desktop-prefs.json');
}

function startupShortcutPath() {
  if (process.platform !== 'win32') return null;
  return path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Atlas.lnk');
}

function syncStartupShortcut(enabled) {
  const bgArgs = app.isPackaged
    ? '--background'
    : `"${path.join(ROOT_DIR, 'electron', 'main.cjs')}" --background`;
  if (process.platform === 'win32') {
    const linkPath = startupShortcutPath();
    if (linkPath) {
      try {
        if (enabled) {
          shell.writeShortcutLink(linkPath, 'create', {
            target: process.execPath,
            args: bgArgs,
            cwd: ROOT_DIR,
            icon: ICON_ICO,
            iconIndex: 0,
            description: 'Atlas Personal Manager (Background Tray)'
          });
        } else if (fs.existsSync(linkPath)) {
          fs.unlinkSync(linkPath);
        }
      } catch {}
    }
    return;
  }
  try {
    app.setLoginItemSettings({
      openAtLogin: enabled,
      path: process.execPath,
      args: app.isPackaged ? ['--background'] : [path.join(ROOT_DIR, 'electron', 'main.cjs'), '--background']
    });
  } catch {}
}

function loadDesktopPrefs() {
  try {
    if (fs.existsSync(prefsPath())) {
      const parsed = JSON.parse(fs.readFileSync(prefsPath(), 'utf-8'));
      return {
        openAtLogin: Boolean(parsed.openAtLogin),
        minimizeToTray: parsed.minimizeToTray !== false,
        shortcut: activeShortcut
      };
    }
  } catch {}
  return { openAtLogin: false, minimizeToTray: true, shortcut: activeShortcut };
}

function saveDesktopPrefs(prefs) {
  const next = {
    openAtLogin: Boolean(prefs?.openAtLogin),
    minimizeToTray: Boolean(prefs?.minimizeToTray),
    shortcut: activeShortcut
  };
  try {
    fs.mkdirSync(path.dirname(prefsPath()), { recursive: true });
    fs.writeFileSync(prefsPath(), JSON.stringify({
      openAtLogin: next.openAtLogin,
      minimizeToTray: next.minimizeToTray
    }, null, 2), 'utf-8');
  } catch {}
  syncStartupShortcut(next.openAtLogin);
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
    args: app.isPackaged ? '' : `"${path.join(ROOT_DIR, 'electron', 'main.cjs')}"`,
    cwd: ROOT_DIR,
    icon: ICON_ICO,
    iconIndex: 0,
    description: 'Atlas Personal Manager & Second Brain'
  });
  return ok ? { ok: true, path: linkPath } : { ok: false, error: 'Failed to write shortcut' };
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function toggleWindow() {
  if (!mainWindow) return;
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    showWindow();
  }
}

function registerHotkey() {
  const candidates = [
    { accelerator: 'CommandOrControl+Alt+A', label: 'Ctrl+Alt+A' },
    { accelerator: 'Alt+Shift+A', label: 'Alt+Shift+A' }
  ];
  for (const item of candidates) {
    try {
      if (globalShortcut.register(item.accelerator, toggleWindow)) {
        activeShortcut = item.label;
        return;
      }
    } catch {}
  }
  activeShortcut = 'Tray icon click';
}

function setupTray() {
  if (tray) return;
  const img = fs.existsSync(ICON_PNG)
    ? nativeImage.createFromPath(ICON_PNG).resize({ width: 16, height: 16 })
    : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip(`Atlas Personal Manager (${activeShortcut})`);

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Show / Hide Atlas (${activeShortcut})`, click: toggleWindow },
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
  tray.on('click', toggleWindow);
}

function isAllowedAppUrl(rawUrl, baseOrigin) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.origin === baseOrigin;
  } catch {
    return false;
  }
}

function createWindow(appUrl, showImmediately) {
  const baseOrigin = new URL(appUrl).origin;
  const iconOpt = fs.existsSync(ICON_ICO) ? ICON_ICO : (fs.existsSync(ICON_PNG) ? ICON_PNG : undefined);

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 940,
    minHeight: 620,
    show: showImmediately,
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
  const dataRoot = app.isPackaged ? app.getPath('userData') : ROOT_DIR;
  process.env.ATLAS_APP_ROOT = ROOT_DIR;
  process.env.ATLAS_DATA_DIR = dataRoot;

  fs.mkdirSync(dataRoot, { recursive: true });
  const envFile = path.join(dataRoot, '.env');
  const envExample = path.join(ROOT_DIR, '.env.example');
  if (!fs.existsSync(envFile) && fs.existsSync(envExample)) {
    try { fs.copyFileSync(envExample, envFile); } catch {}
  }

  const compiledEntry = path.join(ROOT_DIR, 'dist', 'server.mjs');
  let mod;
  if (fs.existsSync(compiledEntry)) {
    mod = await import(pathToFileURL(compiledEntry).href);
  } else {
    const { tsImport } = await import('tsx/esm/api');
    const entryUrl = pathToFileURL(path.join(ROOT_DIR, 'src', 'index.ts')).href;
    const parentUrl = pathToFileURL(__filename).href;
    mod = await tsImport(entryUrl, parentUrl);
  }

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

  app.on('second-instance', (_event, argv) => {
    if (Array.isArray(argv) && (argv.includes('--background') || argv.includes('--hidden'))) {
      return;
    }
    showWindow();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    const initialPrefs = loadDesktopPrefs();
    syncStartupShortcut(initialPrefs.openAtLogin);

    ipcMain.handle('atlas:get-prefs', () => loadDesktopPrefs());
    ipcMain.handle('atlas:set-prefs', (_evt, prefs) => saveDesktopPrefs(prefs));
    ipcMain.handle('atlas:create-shortcut', () => createDesktopShortcut());

    atlasRuntime = await bootBackend();
    registerHotkey();
    setupTray();
    createWindow(atlasRuntime.url, !START_HIDDEN);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && atlasRuntime) {
        createWindow(atlasRuntime.url, true);
      } else {
        showWindow();
      }
    });
  });

  app.on('window-all-closed', () => {
    const prefs = loadDesktopPrefs();
    if (!prefs.minimizeToTray || isQuitting) {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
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
