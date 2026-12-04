const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

test('パッケージ版は同梱エンジンを使い、データは指定した制作フォルダに保存する', () => {
  const modulePath = path.resolve(__dirname, '../electron/paths.cjs');
  assert.ok(fs.existsSync(modulePath), 'パッケージ用のパス解決が必要です');
  const { runtimePaths } = require(modulePath);
  const result = runtimePaths({ packaged: true, appPath: '/Applications/TubeMaker.app/Contents/Resources/app.asar',
    resourcesPath: '/Applications/TubeMaker.app/Contents/Resources', workspace: '/Users/test/My Music' });
  assert.equal(result.executable, '/Applications/TubeMaker.app/Contents/Resources/backend/tubemaker-backend');
  assert.deepEqual(result.args, ['--workspace', '/Users/test/My Music', '--port', '0', '--no-browser']);
  assert.equal(result.settingsPath, '/Users/test/My Music/.tubemaker-settings.json');
  assert.equal(result.cwd, '/Users/test/My Music');
  assert.throws(() => runtimePaths({ packaged: true, appPath: '/App/Resources/app.asar',
    resourcesPath: '/App/Resources', workspace: '/App/Resources/output' }), /制作フォルダ/);
});

test('開発版はPythonスクリプトから同じ制作フォルダを開く', () => {
  const modulePath = path.resolve(__dirname, '../electron/paths.cjs');
  assert.ok(fs.existsSync(modulePath), '開発・パッケージ共通のパス解決が必要です');
  const { runtimePaths } = require(modulePath);
  const result = runtimePaths({ packaged: false, appPath: '/project', workspace: '/project' });
  assert.equal(result.executable, 'python3');
  assert.equal(result.args[0], '/project/app.py');
});
