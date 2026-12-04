const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { runtimePaths } = require('./paths.cjs');

const appRoot = app.getAppPath();
let root = appRoot;
const testing = process.env.TUBEMAKER_TEST === '1';
app.setName('TubeMaker');
if (testing) app.setPath('userData', path.join(process.env.TUBEMAKER_WORKSPACE || root, '.electron-test'));
let settingsPath;
let backend;
let window;
let baseURL;
let quitting = false;
let stopped = false;
let closeAccepted = false;

async function configureWorkspace() {
  const preferences = path.join(app.getPath('userData'), 'workspace.json');
  let preferred = process.env.TUBEMAKER_WORKSPACE;
  if (!preferred && app.isPackaged) {
    for (const file of [preferences, path.join(appRoot, 'install-config.json')]) {
      try {
        const candidate = JSON.parse(fs.readFileSync(file, 'utf8')).workspace;
        if (candidate && fs.statSync(candidate).isDirectory()) { preferred = candidate; break; }
      } catch {}
    }
    if (!preferred) {
      const result = await dialog.showOpenDialog({ title: 'TubeMakerの制作フォルダを選択',
        message: 'このフォルダ内の source に素材を置き、output に動画を保存します。',
        properties: ['openDirectory', 'createDirectory'] });
      if (result.canceled) return false;
      preferred = result.filePaths[0];
    }
  }
  root = path.resolve(preferred || appRoot);
  runtimePaths({ packaged: app.isPackaged, appPath: appRoot, resourcesPath: process.resourcesPath, workspace: root });
  fs.mkdirSync(path.join(root, 'source'), { recursive: true });
  fs.mkdirSync(path.join(root, 'output'), { recursive: true });
  settingsPath = path.join(testing ? app.getPath('userData') : root, '.tubemaker-settings.json');
  if (app.isPackaged && !testing) {
    fs.mkdirSync(path.dirname(preferences), { recursive: true });
    fs.writeFileSync(preferences, JSON.stringify({ workspace: root }));
  }
  return true;
}

async function changeWorkspace() {
  const job = await (await fetch(baseURL + '/api/job')).json();
  if (job.status === 'running') {
    await dialog.showMessageBox(window, { message: '書き出し完了後に制作フォルダを変更できます。' });
    return;
  }
  const result = await dialog.showOpenDialog(window, { title: '制作フォルダを変更', defaultPath: root,
    properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled) return;
  fs.writeFileSync(path.join(app.getPath('userData'), 'workspace.json'), JSON.stringify({ workspace: result.filePaths[0] }));
  app.relaunch(); app.quit();
}

function startBackend() {
  return new Promise((resolve, reject) => {
    const env = { ...process.env,
      PATH: app.isPackaged ? '/usr/bin:/bin' : ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH || '/usr/bin:/bin'].join(path.delimiter),
      PYTHONUNBUFFERED: '1' };
    const runtime = runtimePaths({ packaged: app.isPackaged, appPath: appRoot,
      resourcesPath: process.resourcesPath, workspace: root, python: process.env.TUBEMAKER_PYTHON || 'python3' });
    backend = spawn(runtime.executable, runtime.args, { cwd: runtime.cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('動画処理の起動がタイムアウトしました。')), 20000);
    backend.stdout.on('data', chunk => {
      stdout += chunk;
      const match = stdout.match(/TubeMaker: (http:\/\/127\.0\.0\.1:\d+)/);
      if (match && !baseURL) {
        baseURL = match[1]; clearTimeout(timer); resolve(baseURL);
      }
    });
    backend.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    backend.on('error', error => { clearTimeout(timer); reject(error); });
    backend.on('exit', () => {
      clearTimeout(timer); stopped = true;
      if (!baseURL) reject(new Error(stderr || '動画処理を起動できませんでした。Python 3とFFmpegを確認してください。'));
      else if (!quitting) {
        dialog.showErrorBox('動画処理が終了しました', stderr || 'TubeMakerを起動し直してください。');
        app.quit();
      }
    });
  });
}

function trusted(event) {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame
      || new URL(event.senderFrame.url).origin !== baseURL) throw new Error('許可されていない操作です。');
}

function setupIPC() {
  ipcMain.handle('settings:load', event => {
    trusted(event);
    try { return JSON.parse(fs.readFileSync(settingsPath, 'utf8')); } catch { return {}; }
  });
  ipcMain.handle('settings:save', (event, settings) => {
    trusted(event);
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('設定が不正です。');
    const data = JSON.stringify(settings, null, 2);
    if (data.length > 65536) throw new Error('設定が大きすぎます。');
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath + '.tmp', data);
    fs.renameSync(settingsPath + '.tmp', settingsPath);
  });
  ipcMain.handle('directory:choose', async (event, kind) => {
    trusted(event);
    if (!['input', 'output'].includes(kind)) throw new Error('フォルダの種類が不正です。');
    const current = await (await fetch(baseURL + '/api/paths')).json();
    const result = await dialog.showOpenDialog(window, {
      title: kind === 'input' ? '入力素材フォルダを選択' : '出力フォルダを選択',
      defaultPath: current[kind + '_dir'],
      properties: kind === 'input' ? ['openDirectory'] : ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('result:reveal', async (event, file) => {
    trusted(event);
    const job = await (await fetch(baseURL + '/api/job')).json();
    if (job.status !== 'done' || job.path !== file) throw new Error('完成動画を選んでください。');
    const target = fs.realpathSync(file);
    if (path.extname(target).toLowerCase() !== '.mp4') {
      throw new Error('完成動画を選んでください。');
    }
    shell.showItemInFolder(target);
  });
}

async function createWindow() {
  window = new BrowserWindow({
    width: 1320, height: 1000, minWidth: 820, minHeight: 650, show: false,
    title: 'TubeMaker', backgroundColor: '#101513',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== baseURL) event.preventDefault();
  });
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === 'clipboard-sanitized-write');
  });
  window.webContents.session.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
  window.on('close', async event => {
    if (closeAccepted || quitting) return;
    event.preventDefault();
    try {
      const job = await (await fetch(baseURL + '/api/job')).json();
      if (job.status === 'running') {
        const answer = await dialog.showMessageBox(window, { type: 'question',
          message: '動画を書き出しています', detail: '終了すると、進行中の書き出しを中止します。',
          buttons: ['書き出しを続ける', '中止して終了'], defaultId: 0, cancelId: 0 });
        if (answer.response === 0) return;
      }
    } catch { /* A stopped backend must not prevent closing the app. */ }
    closeAccepted = true; app.quit();
  });
  await window.loadURL(baseURL);
  window.show();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.focus(); } });
  app.whenReady().then(async () => {
    app.dock?.setIcon(path.join(appRoot, 'assets/icon.png'));
    if (!await configureWorkspace()) { app.quit(); return; }
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'TubeMaker', submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' },
        { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] },
      { label: '制作フォルダ', submenu: [
        { label: 'Finderで開く', click: () => shell.openPath(root) },
        { label: '制作フォルダを変更…', enabled: app.isPackaged,
          click: () => changeWorkspace().catch(error => dialog.showErrorBox('制作フォルダの変更', error.message)) },
      ] },
      { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' },
    ]));
    setupIPC(); await startBackend(); await createWindow();
  }).catch(error => { dialog.showErrorBox('TubeMakerを起動できませんでした', error.message); app.quit(); });
}

app.on('before-quit', event => {
  if (backend && !stopped) {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    const timer = setTimeout(() => backend.kill('SIGKILL'), 10000);
    backend.once('exit', () => { clearTimeout(timer); app.quit(); });
    backend.kill('SIGINT');
  }
});
app.on('window-all-closed', () => app.quit());
