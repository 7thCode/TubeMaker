#!/bin/zsh
cd "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ! -d node_modules/electron ]]; then
  echo "初回はこのフォルダで npm install を実行してください。"
  read -r "?Enterで終了します。"
  exit 1
fi
npm start
