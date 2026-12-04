const path = require('node:path');

function runtimePaths({ packaged, appPath, resourcesPath, workspace, python = 'python3' }) {
  const cwd = path.resolve(workspace || appPath);
  if (packaged && (cwd === resourcesPath || cwd.startsWith(resourcesPath + path.sep))) {
    throw new Error('制作フォルダはアプリの外を選択してください。');
  }
  const args = ['--workspace', cwd, '--port', '0', '--no-browser'];
  return {
    executable: packaged ? path.join(resourcesPath, 'backend', 'tubemaker-backend') : python,
    args: packaged ? args : [path.join(appPath, 'app.py'), ...args],
    cwd, settingsPath: path.join(cwd, '.tubemaker-settings.json'),
  };
}

module.exports = { runtimePaths };
