const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

async function build() {
  if (process.platform !== 'darwin') throw new Error('macOSでビルドしてください。');
  const root = path.resolve(__dirname, '..');
  const buildRoot = path.join(root, 'build');
  const stage = path.join(buildRoot, 'electron-app');
  const backend = path.join(buildRoot, 'runtime', 'backend');
  const metadata = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const python = path.join(root, '.venv-build/bin/python');
  if (!fs.existsSync(python)) throw new Error('READMEの手順で .venv-build を作成してください。');
  fs.mkdirSync(buildRoot, { recursive: true });
  const find = executable => execFileSync('/usr/bin/which', [executable], { encoding: 'utf8' }).trim();
  execFileSync(python, ['-m', 'PyInstaller', '--noconfirm', '--onedir', '--name', 'tubemaker-backend',
    '--distpath', path.join(buildRoot, 'python-dist'), '--workpath', path.join(buildRoot, 'pyinstaller'),
    '--specpath', buildRoot, '--add-data', path.join(root, 'web') + ':web',
    '--add-binary', find('ffmpeg') + ':bin', '--add-binary', find('ffprobe') + ':bin',
    path.join(root, 'app.py')], { cwd: root, stdio: 'inherit',
    env: { ...process.env, PYINSTALLER_CONFIG_DIR: path.join(buildRoot, 'pyinstaller-cache') } });
  fs.rmSync(backend, { recursive: true, force: true });
  fs.cpSync(path.join(buildRoot, 'python-dist/tubemaker-backend'), backend, { recursive: true, verbatimSymlinks: true });
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  fs.cpSync(path.join(root, 'electron'), path.join(stage, 'electron'), { recursive: true });
  fs.mkdirSync(path.join(stage, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(root, 'assets/icon.png'), path.join(stage, 'assets/icon.png'));
  fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({ name: metadata.name,
    version: metadata.version, description: metadata.description, main: metadata.main, author: 'TubeMaker' }, null, 2));
  fs.writeFileSync(path.join(stage, 'install-config.json'), JSON.stringify({ workspace: root }));
  // Include build/license information with the local application bundle.
  fs.writeFileSync(path.join(backend, 'FFmpeg-LICENSE.txt'), execFileSync(find('ffmpeg'), ['-L'], { encoding: 'utf8' }));
  const { packager } = await import('@electron/packager');
  const outputs = await packager({ dir: stage, out: path.join(root, 'dist'), name: 'TubeMaker',
    appBundleId: 'local.tubemaker.desktop', appCategoryType: 'public.app-category.video',
    icon: path.join(root, 'assets/icon.icns'),
    platform: 'darwin', arch: process.arch, electronVersion: metadata.devDependencies.electron,
    asar: true, overwrite: true, prune: false, darwinDarkModeSupport: true });
  const application = path.join(outputs[0], 'TubeMaker.app');
  // Preserve relative framework links: Packager's resource copy can rewrite
  // symlinks into absolute build-machine paths, breaking relocation/signing.
  fs.cpSync(backend, path.join(application, 'Contents/Resources/backend'), { recursive: true, verbatimSymlinks: true });
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', application], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', application], { stdio: 'inherit' });
  const zip = path.join(root, 'dist', `TubeMaker-${metadata.version}-mac-${process.arch}.zip`);
  execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', application, zip]);
  console.log(`\nアプリ: ${application}\nZIP: ${zip}`);
}

build().catch(error => { console.error(error); process.exitCode = 1; });
