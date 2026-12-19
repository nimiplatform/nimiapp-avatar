import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  protocol,
  session,
  webContents,
} from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(
    `[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`,
  );
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,

  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const { attachPanel } = await import('./panel.ts');
const { attachControlWindow } = await import('./control-window.ts');
const APP_ID = 'ai.nimi.desktop-avatar';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.ai.nimi.desktop-avatar';
const IS_PRODUCTION_BUNDLE =
  typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined' && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(
  currentDir,
  process.platform === 'win32'
    ? 'app-icon.ico'
    : process.platform === 'darwin'
      ? 'app-icon-macos.png'
      : 'app-icon.png',
);
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error('Packaged App icon is missing.');
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = pathToFileURL(
  path.join(appRoot, 'dist', 'renderer', 'index.html'),
).toString();
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];
let resettingRenderer = false;
let quitting = false;
let tray: Tray;
let mainWindow: BrowserWindow | undefined;

// Independent of the transparent window, so the controls and Nimi Center
// remain reachable after the user hides the character.
function openFromMenu(action: 'show' | 'controls' | 'center') {
  const win = mainWindow;
  if (
    !win ||
    win.isDestroyed() ||
    !isAllowedElectronRendererUrl(win.webContents.getURL(), allowedRendererUrls)
  )
    return;
  if (win.isMinimized()) win.restore();
  if (action === 'show') {
    win.showInactive();
    return;
  }
  win.show();
  win.webContents.send('avatar:menu', action);
}
function installTray() {
  const icon = nativeImage.createFromPath(path.join(currentDir, 'app-icon.png')).resize({ width: 18 });
  tray = new Tray(icon);
  tray.setToolTip('Nimi Avatar');
  const open = openFromMenu;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示桌面伙伴', click: () => open('show') },
      { label: '控制台', click: () => open('controls') },
      { label: 'Nimi Center', click: () => open('center') },
      { type: 'separator' },
      { label: '隐藏窗口', click: () => mainWindow?.hide() },
      { label: '退出 Nimi Avatar', click: () => app.quit() },
    ]),
  );
  if (process.platform === 'win32') tray.on('click', () => open('controls'));
}

app.setName('Nimi Avatar');
if (process.platform === 'win32') {
  app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);
}
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'Nimi Avatar', version: app.getVersion() },
  allowedRendererUrls,
  app,

  menu: {
    buildFromTemplate: (template) => {
      const menu = template as Electron.MenuItemConstructorOptions[];
      if (process.platform === 'darwin')
        menu.push({
          label: '桌面伙伴',
          submenu: [
            { label: '控制台', accelerator: 'Command+,', click: () => openFromMenu('controls') },
            { label: 'Nimi Center', click: () => openFromMenu('center') },
            { type: 'separator' },
            { label: '显示桌面伙伴', click: () => openFromMenu('show') },
            { label: '隐藏窗口', click: () => mainWindow?.hide() },
          ],
        });
      return Menu.buildFromTemplate(menu);
    },
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
  },
});
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);
  registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    onSessionInvalidated: resetAccountScopedRenderer,
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, allow, details) => {
    allow(
      permission === 'media' &&
        Boolean(contents) &&
        isAllowedElectronRendererUrl(contents.getURL(), allowedRendererUrls) &&
        'mediaTypes' in details &&
        details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === 'audio' &&
        details.isMainFrame,
    );
  });
  await createMainWindow();
  installTray();
  app.on('activate', () => {
    const panel = mainWindow;
    if (panel) panel.show();
    else void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (!resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();
});
app.on('before-quit', () => {
  if (quitting) return;
  quitting = true;
  tray?.destroy();
});

function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (windows.length === 0) return;
  if (quitting) {
    // Revocation takes precedence over the ordinary close grace period.
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
    return;
  }
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(
        `[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`,
      );
    });
  } finally {
    resettingRenderer = false;
  }
}

async function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    width: 410,
    height: 680,
    show: false,
    transparent: true,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    title: 'Nimi Avatar',
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  mainWindow = window;
  window.once('closed', () => {
    if (mainWindow === window) mainWindow = undefined;
  });
  chromeHost.bindWindow(window);
  const trusted = (url: string) => isAllowedElectronRendererUrl(url, allowedRendererUrls);
  const alignControls = attachControlWindow(window, currentDir, trusted);
  attachPanel(window, trusted, alignControls);
  window.once('ready-to-show', () => window.showInactive());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  try {
    await window.loadURL(rendererUrl);
  } catch (error) {
    if (!window.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some(
    (value) => value === flag || value.startsWith(prefix),
  );
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:' ||
    !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase()) ||
    !parsed.port ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== '/' && parsed.pathname !== '') ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
