import cgi
import base64
import http.server
import json
import mimetypes
import os
import re
import socketserver
import subprocess
import sys
import tempfile
import time
import threading
import shutil
import urllib.parse
import urllib.request
from datetime import datetime


def find_pandoc() -> str:
    candidates = []
    p = shutil.which("pandoc")
    if p:
        candidates.append(p)
    candidates.extend(
        [
            "/opt/homebrew/bin/pandoc",
            "/usr/local/bin/pandoc",
            "/usr/bin/pandoc",
        ]
    )
    for path in candidates:
        try:
            if path and os.path.exists(path) and os.access(path, os.X_OK):
                return path
        except Exception:
            continue
    return ""


def run_pandoc(pandoc_path: str, docx_path: str, to_format: str) -> str:
    proc = subprocess.run(
        [
            pandoc_path,
            "--from=docx",
            f"--to={to_format}",
            "--wrap=none",
            docx_path,
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        detail = (proc.stderr or "").strip() or "pandoc 执行失败"
        raise RuntimeError(detail)
    return proc.stdout or ""


def sniff_content_type(path: str) -> str:
    try:
        with open(path, "rb") as f:
            head = f.read(512) or b""
    except Exception:
        head = b""

    # Magic bytes first (more reliable than extension for Quick Look outputs).
    if head.startswith(b"%PDF-"):
        return "application/pdf"
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if head.startswith(b"GIF87a") or head.startswith(b"GIF89a"):
        return "image/gif"
    if head.startswith(b"II*\x00") or head.startswith(b"MM\x00*"):
        return "image/tiff"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    try:
        low = head.lstrip().lower()
        if low.startswith(b"<!doctype html") or b"<html" in low[:256]:
            return "text/html"
    except Exception:
        pass

    # Fallback to extension.
    lower = (path or "").lower()
    if lower.endswith(".pdf"):
        return "application/pdf"
    if lower.endswith(".png"):
        return "image/png"
    if lower.endswith((".jpg", ".jpeg")):
        return "image/jpeg"
    if lower.endswith(".gif"):
        return "image/gif"
    if lower.endswith((".tif", ".tiff")):
        return "image/tiff"
    if lower.endswith(".webp"):
        return "image/webp"
    return "application/octet-stream"


def pages_app_path() -> str:
    candidates = [
        "/Applications/Pages.app",
        os.path.join(os.path.expanduser("~"), "Applications", "Pages.app"),
    ]
    for p in candidates:
        try:
            if os.path.exists(p):
                return p
        except Exception:
            continue
    return ""


def export_pdf_via_pages(docx_path: str, out_pdf_path: str, timeout_sec: float = 60.0) -> str:
    """
    Returns empty string on success; otherwise returns an error message.
    """
    if not pages_app_path():
        return "未找到 Pages.app"
    script = r"""
on run argv
  set inPosix to item 1 of argv
  set outPosix to item 2 of argv
  set inFile to POSIX file inPosix
  set outFile to POSIX file outPosix
  tell application "Pages"
    set theDoc to open inFile
    delay 0.2
    try
      tell theDoc to export to outFile as PDF
    on error
      export theDoc to outFile as PDF
    end try
    close theDoc saving no
  end tell
end run
"""
    try:
        proc = subprocess.run(
            ["/usr/bin/osascript", "-", docx_path, out_pdf_path],
            input=script,
            text=True,
            capture_output=True,
            timeout=timeout_sec,
        )
    except subprocess.TimeoutExpired:
        return "Pages 导出超时（可能卡在权限/弹窗）"
    except Exception as e:
        return f"Pages 导出异常：{e}"

    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        return detail or "Pages 导出失败"

    if not os.path.exists(out_pdf_path) or os.path.getsize(out_pdf_path) <= 0:
        return "Pages 未生成 PDF 文件"

    if sniff_content_type(out_pdf_path) != "application/pdf":
        return "Pages 输出不是 PDF"
    return ""


def export_pdf_via_cupsfilter(docx_path: str, out_pdf_path: str, timeout_sec: float = 60.0) -> str:
    cupsfilter = "/usr/sbin/cupsfilter"
    if not os.path.exists(cupsfilter):
        return "系统缺少 cupsfilter"
    try:
        with open(out_pdf_path, "wb") as out:
            proc = subprocess.run(
                [cupsfilter, "-m", "application/pdf", docx_path],
                stdout=out,
                stderr=subprocess.PIPE,
                timeout=timeout_sec,
            )
    except subprocess.TimeoutExpired:
        return "cupsfilter 转换超时"
    except Exception as e:
        return f"cupsfilter 转换异常：{e}"

    if proc.returncode != 0:
        detail = (proc.stderr or b"").decode("utf-8", errors="replace").strip()
        return detail or "cupsfilter 转换失败"

    if not os.path.exists(out_pdf_path) or os.path.getsize(out_pdf_path) <= 0:
        return "cupsfilter 未生成 PDF 文件"
    if sniff_content_type(out_pdf_path) != "application/pdf":
        return "cupsfilter 输出不是 PDF"
    return ""


def count_pdf_pages_from_bytes(data: bytes) -> int:
    try:
        if not data:
            return 0
        # Heuristic: count /Type /Page occurrences (excluding /Pages).
        n = len(re.findall(rb"/Type\s*/Page\b", data))
        return int(n)
    except Exception:
        return 0


class AppHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def end_headers(self):
        # Avoid browser caching stale JS/CSS when iterating locally.
        try:
            self.send_header("Cache-Control", "no-store")
        except Exception:
            pass
        return super().end_headers()

    def send_json(self, payload: dict, status: int = 200) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/health":
            return self.send_json(
                {
                    "ok": True,
                    "engines": {
                        "pandoc": bool(find_pandoc()),
                        "textutil": bool(os.path.exists("/usr/bin/textutil")),
                    },
                }
            )
        return super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/convert":
            return self.handle_convert(parsed)
        if parsed.path == "/api/pdf":
            return self.handle_pdf()
        if parsed.path == "/api/shutdown":
            self.send_json({"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self.send_error(404, "Not Found")

    def handle_convert(self, parsed: urllib.parse.ParseResult) -> None:
        qs = urllib.parse.parse_qs(parsed.query or "")
        engine = (qs.get("engine") or ["auto"])[0]
        engine = str(engine or "auto").strip().lower()
        if engine not in ("auto", "pandoc", "textutil"):
            engine = "auto"

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type:
            return self.send_json({"error": "请求格式错误：需要 multipart/form-data"}, status=400)

        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            return self.send_json({"error": "未收到文件内容"}, status=400)
        if length > 50 * 1024 * 1024:
            return self.send_json({"error": "文件过大（最大 50MB）"}, status=413)

        form = cgi.FieldStorage(
            fp=self.rfile,
            headers=self.headers,
            environ={"REQUEST_METHOD": "POST", "CONTENT_TYPE": content_type},
        )
        if "file" not in form:
            return self.send_json({"error": "缺少文件字段 file"}, status=400)

        fileitem = form["file"]
        filename = getattr(fileitem, "filename", "") or ""
        if not filename.lower().endswith(".docx"):
            return self.send_json({"error": "仅支持 .docx（不支持老的 .doc）"}, status=400)

        if not hasattr(fileitem, "file") or fileitem.file is None:
            return self.send_json({"error": "文件读取失败"}, status=400)

        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(prefix="word2md_", suffix=".docx", delete=False) as tmp:
                tmp_path = tmp.name
                while True:
                    chunk = fileitem.file.read(1024 * 1024)
                    if not chunk:
                        break
                    tmp.write(chunk)

            if engine in ("auto", "pandoc"):
                pandoc = find_pandoc()
                if not pandoc:
                    if engine == "pandoc":
                        return self.send_json(
                            {
                                "error": "未找到 pandoc，无法使用在线转换",
                                "detail": "请先安装 pandoc（macOS 可用 brew install pandoc），或切换为离线(textutil)模式。",
                            },
                            status=500,
                        )
                else:
                    try:
                        # Avoid raw HTML in Markdown as much as possible (e.g., complex Word tables).
                        md = run_pandoc(pandoc, tmp_path, "gfm-raw_html")
                        html = run_pandoc(pandoc, tmp_path, "html")
                        return self.send_json({"engine": "pandoc", "html": html, "markdown": md, "warnings": []})
                    except Exception as e:
                        return self.send_json({"error": "pandoc 转换失败", "detail": str(e)}, status=500)

            textutil = "/usr/bin/textutil"
            if not os.path.exists(textutil):
                return self.send_json({"error": "系统缺少 /usr/bin/textutil，无法离线转换"}, status=500)

            proc = subprocess.run(
                [
                    textutil,
                    "-convert",
                    "html",
                    "-stdout",
                    "-encoding",
                    "UTF-8",
                    "-noload",
                    "-nostore",
                    tmp_path,
                ],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                return self.send_json(
                    {"error": "textutil 转换失败", "detail": (proc.stderr or "").strip()},
                    status=500,
                )

            html = proc.stdout or ""
            return self.send_json({"engine": "textutil", "html": html, "warnings": []})
        except Exception as e:
            return self.send_json({"error": "转换异常", "detail": str(e)}, status=500)
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except Exception:
                    pass

    def handle_pdf(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query or "")
        force_pdf = str((qs.get("forcePdf") or ["0"])[0]).strip() in ("1", "true", "yes")
        as_download = str((qs.get("download") or ["0"])[0]).strip() in ("1", "true", "yes")

        content_type = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in content_type:
            self.send_json({"error": "请求格式错误：需要 multipart/form-data"}, status=400)
            return

        try:
            length = int(self.headers.get("Content-Length") or "0")
        except ValueError:
            length = 0
        if length <= 0:
            self.send_json({"error": "未收到文件内容"}, status=400)
            return
        if length > 50 * 1024 * 1024:
            self.send_json({"error": "文件过大（最大 50MB）"}, status=413)
            return

        form = cgi.FieldStorage(
            fp=self.rfile,
            headers=self.headers,
            environ={"REQUEST_METHOD": "POST", "CONTENT_TYPE": content_type},
        )
        if "file" not in form:
            self.send_json({"error": "缺少文件字段 file"}, status=400)
            return

        fileitem = form["file"]
        filename = getattr(fileitem, "filename", "") or ""
        if not filename.lower().endswith(".docx"):
            self.send_json({"error": "仅支持 .docx（不支持老的 .doc）"}, status=400)
            return

        if not hasattr(fileitem, "file") or fileitem.file is None:
            self.send_json({"error": "文件读取失败"}, status=400)
            return

        def collect_files(root_dir: str) -> list:
            items = []
            try:
                for root, _, files in os.walk(root_dir):
                    for name in files:
                        path = os.path.join(root, name)
                        if os.path.isfile(path):
                            try:
                                if os.path.getsize(path) <= 0:
                                    continue
                            except Exception:
                                pass
                            items.append(path)
            except Exception:
                return []
            return items

        def safe_size(path: str) -> int:
            try:
                return int(os.path.getsize(path))
            except Exception:
                return 0

        def pick_preview(paths: list) -> tuple:
            """
            Returns (kind, payload, content_type, score)
            - kind: "file" or "html"
            - payload: file path for kind=file; bytes for kind=html
            - content_type: response content-type
            - score: 0 best (pdf), 1 multipage html, 2 image, 9 none
            """
            paths = list(paths or [])
            if not paths:
                return ("", b"", "", 9)

            pdfs = []
            images = []
            for p in paths:
                ct = sniff_content_type(p)
                if ct == "application/pdf":
                    pdfs.append((safe_size(p), p))
                elif ct.startswith("image/"):
                    images.append((p, ct, safe_size(p)))

            if pdfs:
                pdfs.sort(key=lambda x: x[0], reverse=True)
                _, best = pdfs[0]
                return ("file", best, "application/pdf", 0)

            if images:
                images.sort(key=lambda x: x[0])
                filtered = [(p, ct, s) for (p, ct, s) in images if s >= 1024]
                if len(filtered) >= 2:
                    parts = [
                        "<!doctype html><html><head><meta charset='utf-8'/>"
                        "<meta name='viewport' content='width=device-width, initial-scale=1'/>"
                        "<title>Word2Markdown 预览</title>"
                        "<style>body{margin:0;background:#0b1220;color:#e6edf3;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,PingFang SC,Microsoft YaHei,sans-serif}"
                        ".page{display:flex;justify-content:center;padding:14px}"
                        ".page img{max-width:min(980px,95vw);height:auto;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.35);background:#fff}"
                        ".hint{padding:10px 14px;color:rgba(230,237,243,.8);font-size:12px;text-align:center}</style>"
                        "</head><body><div class='hint'>多页图片预览（可滚动）</div>"
                    ]
                    for p, ct, _s in filtered[:80]:
                        try:
                            with open(p, "rb") as f:
                                raw = f.read()
                            b64 = base64.b64encode(raw).decode("ascii")
                            parts.append(f"<div class='page'><img alt='page' src='data:{ct};base64,{b64}'/></div>")
                        except Exception:
                            continue
                    parts.append("</body></html>")
                    return ("html", "".join(parts).encode("utf-8"), "text/html; charset=utf-8", 1)

                # Single image fallback (usually first page).
                p, ct, _s = max(images, key=lambda x: x[2])
                return ("file", p, ct, 2)

            return ("", b"", "", 9)

        tmp_docx = None
        tmp_pdf = None
        out_dir_preview = None
        out_dir_preview2 = None
        out_dir_thumb = None
        out_file = None
        out_bytes = None
        out_kind = ""
        content_type = ""
        chosen_mode = ""
        try:
            with tempfile.NamedTemporaryFile(prefix="word2md_", suffix=".docx", delete=False) as tmp:
                tmp_docx = tmp.name
                while True:
                    chunk = fileitem.file.read(1024 * 1024)
                    if not chunk:
                        break
                    tmp.write(chunk)

            # Prefer generating a real PDF file first (Pages export), then preview that PDF.
            try:
                with tempfile.NamedTemporaryFile(prefix="word2md_", suffix=".pdf", delete=False) as tmp:
                    tmp_pdf = tmp.name
                pages_err = export_pdf_via_pages(tmp_docx, tmp_pdf)
                if not pages_err:
                    with open(tmp_pdf, "rb") as f:
                        data = f.read()
                    pages = count_pdf_pages_from_bytes(data)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/pdf")
                    self.send_header("Cache-Control", "no-store")
                    disp = "attachment" if as_download else "inline"
                    self.send_header("Content-Disposition", f'{disp}; filename="preview.pdf"')
                    try:
                        self.send_header("X-Word2MD-Preview-Type", "application/pdf")
                        self.send_header("X-Word2MD-Preview-Mode", "pdf-pages")
                        self.send_header("X-Word2MD-Pdf-Pages", str(pages))
                    except Exception:
                        pass
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                else:
                    append_log(f"pages pdf export fallback: {pages_err}")
            except Exception:
                # Fall back to Quick Look below.
                pass

            # Second try: cupsfilter docx -> pdf (may work even when Pages automation fails).
            try:
                if not tmp_pdf:
                    with tempfile.NamedTemporaryFile(prefix="word2md_", suffix=".pdf", delete=False) as tmp:
                        tmp_pdf = tmp.name
                cups_err = export_pdf_via_cupsfilter(tmp_docx, tmp_pdf)
                if not cups_err:
                    with open(tmp_pdf, "rb") as f:
                        data = f.read()
                    pages = count_pdf_pages_from_bytes(data)
                    self.send_response(200)
                    self.send_header("Content-Type", "application/pdf")
                    self.send_header("Cache-Control", "no-store")
                    disp = "attachment" if as_download else "inline"
                    self.send_header("Content-Disposition", f'{disp}; filename="preview.pdf"')
                    try:
                        self.send_header("X-Word2MD-Preview-Type", "application/pdf")
                        self.send_header("X-Word2MD-Preview-Mode", "pdf-cupsfilter")
                        self.send_header("X-Word2MD-Pdf-Pages", str(pages))
                    except Exception:
                        pass
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                else:
                    append_log(f"cupsfilter pdf export fallback: {cups_err}")
            except Exception:
                pass

            if force_pdf:
                self.send_json(
                    {
                        "error": "无法生成 PDF（已禁用回退）",
                        "detail": "Pages 与 cupsfilter 均失败；请用“下载 PDF”检查日志并反馈。",
                    },
                    status=500,
                )
                return

            qlmanage = shutil.which("qlmanage") or "/usr/bin/qlmanage"
            if not os.path.exists(qlmanage):
                self.send_json({"error": "系统缺少 qlmanage，无法生成预览"}, status=500)
                return

            out_dir_preview = tempfile.mkdtemp(prefix="word2md_ql_")
            proc = subprocess.run(
                [
                    qlmanage,
                    "-p",
                    "-o",
                    out_dir_preview,
                    "-x",
                    tmp_docx,
                ],
                capture_output=True,
                text=True,
            )
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or "").strip()
                self.send_json({"error": "Quick Look 生成预览失败", "detail": detail}, status=500)
                return

            candidates = collect_files(out_dir_preview)
            out_kind, payload, content_type, score = pick_preview(candidates)
            chosen_mode = "preview-x"

            # If preview only yields a single image (often only first page), try local computation (without -x).
            if score >= 2:
                out_dir_preview2 = tempfile.mkdtemp(prefix="word2md_ql_local_")
                proc2 = subprocess.run(
                    [
                        qlmanage,
                        "-p",
                        "-o",
                        out_dir_preview2,
                        tmp_docx,
                    ],
                    capture_output=True,
                    text=True,
                )
                if proc2.returncode == 0:
                    candidates2 = collect_files(out_dir_preview2)
                    out_kind2, payload2, content_type2, score2 = pick_preview(candidates2)
                    if score2 < score:
                        out_kind, payload, content_type, score = out_kind2, payload2, content_type2, score2
                        chosen_mode = "preview-local"

            # If still not PDF/multipage, fallback to thumbnail mode (image only).
            if score >= 2:
                out_dir_thumb = tempfile.mkdtemp(prefix="word2md_ql_t_")
                proc_t = subprocess.run(
                    [
                        qlmanage,
                        "-t",
                        "-s",
                        "2000",
                        "-o",
                        out_dir_thumb,
                        "-x",
                        tmp_docx,
                    ],
                    capture_output=True,
                    text=True,
                )
                if proc_t.returncode == 0:
                    candidates_t = collect_files(out_dir_thumb)
                    out_kind_t, payload_t, content_type_t, score_t = pick_preview(candidates_t)
                    if score_t <= score:
                        out_kind, payload, content_type, score = out_kind_t, payload_t, content_type_t, score_t
                        chosen_mode = "thumbnail"

            if score >= 9 or not content_type:
                detail = (proc.stderr or proc.stdout or "").strip()
                top = []
                for p in sorted(candidates)[:20]:
                    top.append(f"- {os.path.relpath(p, out_dir_preview)} ({sniff_content_type(p)})")
                self.send_json(
                    {
                        "error": "Quick Look 未生成可用的预览",
                        "detail": (detail + "\n" if detail else "") + "\n".join(top),
                    },
                    status=500,
                )
                return

            if out_kind == "html":
                out_bytes = payload
            elif out_kind == "file":
                out_file = payload
                with open(out_file, "rb") as f:
                    out_bytes = f.read()
            else:
                self.send_json({"error": "生成预览失败", "detail": "未选择到可用输出"}, status=500)
                return

            data = out_bytes or b""
            if not data:
                self.send_json({"error": "生成预览失败", "detail": "返回内容为空"}, status=500)
                return

            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            if (content_type or "").lower().startswith("application/pdf"):
                self.send_header("Content-Disposition", 'inline; filename="preview.pdf"')
            try:
                self.send_header("X-Word2MD-Preview-Type", content_type)
                if out_file:
                    self.send_header("X-Word2MD-Preview-File", os.path.basename(out_file))
                self.send_header("X-Word2MD-Preview-Mode", chosen_mode)
            except Exception:
                pass
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except Exception as e:
            self.send_json({"error": "生成预览异常", "detail": str(e)}, status=500)
        finally:
            for p in (tmp_docx, tmp_pdf, out_file):
                if not p:
                    continue
                try:
                    os.unlink(p)
                except Exception:
                    pass
            for d in (out_dir_preview, out_dir_thumb):
                if not d:
                    continue
                try:
                    shutil.rmtree(d, ignore_errors=True)
                except Exception:
                    pass
            if out_dir_preview2:
                try:
                    shutil.rmtree(out_dir_preview2, ignore_errors=True)
                except Exception:
                    pass


def open_url(url: str) -> None:
    url = str(url or "").strip()
    if not url:
        return
    try:
        subprocess.run(["/usr/bin/open", url], check=False, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return
    except Exception:
        pass
    try:
        subprocess.run(
            ["/usr/bin/osascript", "-e", f'open location "{url}"'],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except Exception:
        pass


def append_log(line: str) -> None:
    try:
        log_dir = os.path.join(os.path.expanduser("~"), "Library", "Logs")
        os.makedirs(log_dir, exist_ok=True)
        log_file = os.path.join(log_dir, "Word2Markdown.log")
        ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with open(log_file, "a", encoding="utf-8") as f:
            f.write(f"[{ts}] {line.rstrip()}\n")
    except Exception:
        pass


def health_ok(base_url: str) -> bool:
    try:
        with urllib.request.urlopen(base_url + "api/health", timeout=0.35) as resp:
            if resp.status != 200:
                return False
            data = json.loads(resp.read().decode("utf-8", errors="replace"))
            return bool(data.get("ok"))
    except Exception:
        return False


def main() -> int:
    if len(sys.argv) != 2:
        print("用法: python3 run_server.py <静态目录>", file=sys.stderr)
        return 2

    root_dir = os.path.abspath(sys.argv[1])
    if not os.path.isdir(root_dir):
        print(f"目录不存在: {root_dir}", file=sys.stderr)
        return 2

    os.chdir(root_dir)

    class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    mimetypes.add_type("application/javascript", ".js")
    handler = lambda *args, **kwargs: AppHandler(*args, directory=root_dir, **kwargs)

    ports = [51733, 51734, 51735, 51736]
    for port in ports:
        url = f"http://127.0.0.1:{port}/"
        if health_ok(url):
            open_url(url)
            return 0

    server = None
    url = None
    bind_errors = []
    for port in ports:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), handler)
            url = f"http://127.0.0.1:{port}/"
            break
        except OSError as e:
            bind_errors.append(f"{port}: {e}")
            continue

    if server is None or url is None:
        if bind_errors:
            append_log("端口绑定失败：\n" + "\n".join(bind_errors))
            print("端口绑定失败：", file=sys.stderr)
            for line in bind_errors:
                print(f"- {line}", file=sys.stderr)
        subprocess.run(
            [
                "/usr/bin/osascript",
                "-e",
                'display alert "启动失败" message "本地端口被占用，无法启动服务。请关闭其他实例或重启后再试。" as critical',
            ],
            check=False,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return 1

    def open_browser_once():
        time.sleep(0.15)
        open_url(url)

    threading.Thread(target=open_browser_once, daemon=True).start()
    print(url)
    append_log(f"server started: {url}")

    try:
        server.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
