# Word（DOCX）转 Markdown（在线/离线双模式）

功能：
- 上传 `.docx` 后左侧预览（HTML 渲染）
- 点击“转换为 Markdown”后右侧显示完整 Markdown
- 支持复制与下载 `.md`

说明：
- 目前仅支持 `.docx`（不支持旧格式 `.doc`）。
- Word 预览使用 macOS 自带 `textutil` 渲染 HTML。
- PDF 预览使用 `textutil` 生成 PDF（用于与原文件精确对照）。
- Markdown 支持在线（`pandoc`，推荐）或离线兜底（前端从 HTML 转换）。
- 对含合并单元格/用于排版的复杂表格，会自动“扁平化”为列表与正文段落，尽量避免输出原始 HTML。
- 对 Word 的“多级标题编号”（如“一、”“（一）”）在某些文档中会被库省略的情况，页面会尝试自动补全编号并写入到预览与 Markdown。
- 对 Word 的“多级列表编号”（如“1.”下的“（1）”）若在 HTML 中被拆成独立的 `<ol>`，页面会按上下文自动推断其层级并用“（1）”样式显示。
- Markdown 输出框显示为 4 号宋体，标题行会额外加粗（例如 `## **标题**`）。

## 本地运行

### 方式 1：带转换能力（推荐）

在线模式依赖 `pandoc`（请先确保本机可执行 `pandoc --version`）。

启动本地服务：

```bash
cd word2md-在线
python3 scripts/run_server.py .
```

终端会输出本地访问地址（例如 `http://127.0.0.1:51733/`），打开后上传 `.docx` 即可转换；页面右上角可切换“在线（Pandoc）/离线（textutil）”。

### 方式 2：仅打开页面（不含转换）

任意静态服务器即可，例如：

```bash
cd word2md-在线
python3 -m http.server 5173
```

然后打开：
- `http://localhost:5173`

注意：静态服务器模式不包含转换能力（需要 `/api/convert` 后端），要转换请使用上面的 `python3 scripts/run_server.py .` 或下方 `.app`。

## macOS 可执行程序（.app）

已提供打包脚本，可生成可双击打开的程序：

```bash
cd word2md-在线
bash scripts/build-macos-app.sh
```

生成后双击打开：
- `word2md-在线/dist/Word2Markdown.app`

说明：
- 程序会在本机启动本地服务（默认尝试端口 `51733–51736`），并自动打开浏览器。
- 已做“单实例”处理：重复双击不会再开多个服务，只会打开已运行实例的页面。
- 若未自动拉起浏览器，可查看日志 `~/Library/Logs/Word2Markdown.log`。
- 在线模式需要本机安装 `pandoc`；离线模式需系统存在 `/usr/bin/textutil`（macOS 自带）。
- 若你更新了 `.app` 但仍打开到旧页面，请先在页面右下角点“退出程序”（或重启电脑），再双击新 `.app`。
