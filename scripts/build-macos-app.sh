#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_NAME="Word2Markdown"
DIST_DIR="$ROOT_DIR/dist"
APP_DIR="$DIST_DIR/${APP_NAME}.app"

mkdir -p "$DIST_DIR"
rm -rf "$APP_DIR"

mkdir -p "$APP_DIR/Contents/MacOS"
mkdir -p "$APP_DIR/Contents/Resources/www"
mkdir -p "$APP_DIR/Contents/Resources/scripts"

cat >"$APP_DIR/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>CFBundleDevelopmentRegion</key>
    <string>zh_CN</string>
    <key>CFBundleExecutable</key>
    <string>Word2Markdown</string>
    <key>CFBundleIdentifier</key>
    <string>local.word2markdown.app</string>
    <key>CFBundleInfoDictionaryVersion</key>
    <string>6.0</string>
    <key>CFBundleName</key>
    <string>Word2Markdown</string>
    <key>CFBundlePackageType</key>
    <string>APPL</string>
    <key>CFBundleShortVersionString</key>
    <string>1.0.0</string>
    <key>CFBundleVersion</key>
    <string>1</string>
  </dict>
</plist>
PLIST

cat >"$APP_DIR/Contents/MacOS/Word2Markdown" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:${PATH:-}"
DIR="$(cd "$(dirname "$0")" && pwd)"
RES="$DIR/../Resources"
PY="/usr/bin/python3"

if [[ ! -x "$PY" ]]; then
  osascript -e 'display alert "找不到 Python3" message "请安装 Python3 后再运行（macOS 通常自带 /usr/bin/python3）。" as critical'
  exit 1
fi

osascript -e 'display notification "正在启动本地服务并打开浏览器…" with title "Word2Markdown"' >/dev/null 2>&1 || true

"$PY" "$RES/scripts/run_server.py" "$RES/www"
SH

chmod +x "$APP_DIR/Contents/MacOS/Word2Markdown"

cp "$ROOT_DIR/index.html" "$APP_DIR/Contents/Resources/www/index.html"
cp "$ROOT_DIR/styles.css" "$APP_DIR/Contents/Resources/www/styles.css"
cp "$ROOT_DIR/app.js" "$APP_DIR/Contents/Resources/www/app.js"
cp "$ROOT_DIR/README.md" "$APP_DIR/Contents/Resources/www/README.md"

cp "$ROOT_DIR/scripts/run_server.py" "$APP_DIR/Contents/Resources/scripts/run_server.py"

echo "已生成: $APP_DIR"
