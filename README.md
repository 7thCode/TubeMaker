# TubeMaker

複数の音源を順番につなぎ、背景動画をループしてMP4を書き出すElectronアプリです。
音声・映像の処理はこのMac上のFFmpegで行います。

## 起動

パッケージ版は `dist/TubeMaker-darwin-arm64/TubeMaker.app` をダブルクリックします。
Python・FFmpegを同梱しているため、パッケージ版の起動にNode.jsやHomebrewは不要です。
アプリは別のフォルダへ移動できます。現在の制作フォルダを初期設定として使い、見つからない場合は選択画面を開きます。
メニューバーの「制作フォルダ」から場所を変更できます。
画面上部の「入力素材フォルダ」「出力フォルダ」は、それぞれ独立した任意の場所を指定できます。
「参照…」でフォルダを選ぶと即時に反映します。絶対パスを直接入力する場合は「パスを適用」を押してください。
書き出し設定には、出力ファイルのフルパスも表示します。

ソースから起動する場合：

Finderで `TubeMaker.command` をダブルクリックするか、このフォルダで実行します。

```sh
npm start
```

初回セットアップは `npm ci`。Node.js、Python 3.10以上、FFmpeg / ffprobe が必要です。
この環境にはセットアップ済みです。

## macOSパッケージの作成

```sh
python3.13 -m venv .venv-build
.venv-build/bin/python -m pip install -r requirements-build.txt
npm ci
npm run package:mac
npm run test:packaged
```

`dist/TubeMaker-darwin-arm64/TubeMaker.app` と `dist/TubeMaker-0.1.2-mac-arm64.zip` を生成します。
アイコンの原本 `assets/icon.svg` を編集した場合は、パッケージ作成前に `npm run icon:build` を実行します。
Apple Silicon向けに、ビルドしたMacのPython 3.13・FFmpegと必要な共有ライブラリを同梱しています。
開発者IDによる署名・Appleの公証は行わず、ローカル実行用のアドホック署名を付けています。
素材・完成動画・テストデータはパッケージに含めません。

パッケージ版の検証では開発用Python・FFmpegをPATHから外し、別の制作フォルダで起動・クロスフェード付き書き出し・再生を確認します。
バンドル内のシンボリックリンクが外部のビルドフォルダを参照していないことも確認します。
ビルドには [Electron Packager](https://electron.github.io/packager/main/interfaces/Options.html) と [PyInstaller](https://pyinstaller.org/en/stable/usage.html) を使用しています。

## 使い方

1. 「入力素材フォルダ」に音源と背景動画がある場所を指定します。初期値は `source/` です。素材を追加したら「素材を再読み込み」を押します。
2. 使用する曲をチェックし、↑ ↓ で曲順を変更します。▶ で個別に試聴できます。
3. 背景動画を選びます。音声の全体尺まで繰り返します。背景動画の音声は使用しません。
4. クロスフェードを設定します。初期値は **0.5秒**。前の曲の末尾と次の曲の先頭が指定秒数だけ重なり、音量が直線的に切り替わります。0秒なら単純に連結します。最初の曲の冒頭・最後の曲の末尾への独立したフェードは加えません。
5. 「出力フォルダ」で保存先を指定します（初期値は `output/`）。出力ファイル名と、必要なら保存先内のサブフォルダを指定し、「動画を書き出す」を押します。
6. 完了後はアプリ内で再生、Finderで表示、チャプター時刻のコピーができます。

設定と曲順は `.tubemaker-settings.json` に保存され、次回起動時に復元します。
入力・出力パスは制作フォルダの `.tubemaker-paths.json` に保存します。
入力フォルダは既存のフォルダを指定してください。出力フォルダは未作成の場合に作成します。
書き出し中はパスを変更できません。直接入力したパスが未適用の間も、書き出しボタンを無効にします。
同じ出力ファイルが存在する場合は上書きせず、ファイル名の変更を案内します。
処理中は中止できます。中止時には一時ファイルを削除します。

## 出力

- MP4 / H.264 / AAC 320 kbps / 48 kHz ステレオ。
- 解像度とフレームレートは背景動画に従います。
- H.264 / yuv420p の背景は再圧縮せずにループ。それ以外はH.264に変換します。
- 合成時の音声は一時的なPCM WAVを使用し、最後にAACへ変換します。一時保存用の空き容量が必要です。
- 音源間の重複時間を引いた長さで出力します。映像の末尾はフレーム単位で最大数フレームの差が生じる場合があります。
- チャプターは次の曲が鳴り始める時刻です。秒未満を切り捨てて表示します。

今回の素材は10曲・全体31分35.38秒（クロスフェード0.5秒）、背景1920×1080 / 25 fpsです。
素材・完成動画のアップロードは行いません。

## 開発・検証

```sh
npm test
npm run test:desktop
npm run test:paths
TUBEMAKER_PACKAGED=1 npm run test:paths
```

Pythonテストは短い音源と動画を自動生成し、クロスフェード中の両周波数、出力尺、単曲・フェードなし、入力検証、上書き防止、中止、HTTP APIとメディア配信を確認します。
Electronテストは今回の `source/` 内の10曲を使い、実ウィンドウで曲順・設定・試聴を検証します。

```sh
TUBEMAKER_RENDER=1 npm run test:desktop
```

この追加検証は実素材全曲を `output/After-Hours-01.mp4` に書き出します。同名ファイルがあると失敗するため、未出力時に実行してください。
画面キャプチャは `output/playwright/`、テスト用のElectron設定は `.electron-test/` に保存します。

構成は `electron/`（ウィンドウ・設定保存）、`web/`（画面）、`app.py`（ローカルAPI）、`engine.py`（動画合成）です。
PythonのAPIは `127.0.0.1` の空きポートで起動し、Electron終了時に停止します。
ElectronはNode.jsを画面から分離し、[公式のセキュリティガイド](https://www.electronjs.org/docs/latest/tutorial/security)に沿ってコンテキスト分離とサンドボックスを有効にしています。
