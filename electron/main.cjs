const { app, BrowserWindow, dialog, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

let serverHandle = null;
let mainWindow = null;

function resolveDistDir(appRoot) {
  if (app.isPackaged && process.resourcesPath) {
    const unpackedDist = path.join(process.resourcesPath, 'app.asar.unpacked', 'dist');
    if (fs.existsSync(unpackedDist)) {
      return unpackedDist;
    }
  }
  return path.join(appRoot, 'dist');
}

async function startEmbeddedBackend() {
  process.env.OH_MY_RTSP_EMBEDDED = '1';
  process.env.NODE_ENV = 'production';

  const appRoot = path.join(__dirname, '..');
  const serverBundlePath = path.join(appRoot, 'dist-electron', 'server.cjs');
  const distDir = resolveDistDir(appRoot);
  const { startServer } = require(serverBundlePath);

  const preferredPorts = [34567, 34568, 34569, 0];
  let lastError = null;
  for (const port of preferredPorts) {
    try {
      serverHandle = await startServer({
        port,
        host: '127.0.0.1',
        distDir,
        isProduction: true,
      });
      return serverHandle;
    } catch (err) {
      lastError = err;
      if (err && err.code !== 'EADDRINUSE') {
        throw err;
      }
    }
  }
  throw lastError || new Error('Failed to bind local desktop server port');
}

function createMainWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 620,
    title: 'Oh My RTSP',
    backgroundColor: '#F2EAC5',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'fullscreen') {
      callback(true);
      return;
    }
    callback(false);
  });

  try {
    const handle = await startEmbeddedBackend();
    createMainWindow(handle.port);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    dialog.showErrorBox('Oh My RTSP Startup Error', message);
    app.quit();
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
      createMainWindow(serverHandle.port);
    }
  });
});

app.on('before-quit', async () => {
  if (serverHandle && typeof serverHandle.close === 'function') {
    try {
      await serverHandle.close();
    } catch {
      // ignore cleanup error on exit
    }
    serverHandle = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
