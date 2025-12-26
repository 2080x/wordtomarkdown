const els = {
  fileInput: document.getElementById("fileInput"),
  fileLabel: document.getElementById("fileLabel"),
  convertBtn: document.getElementById("convertBtn"),
  copyBtn: document.getElementById("copyBtn"),
  downloadBtn: document.getElementById("downloadBtn"),
  downloadPdfBtn: document.getElementById("downloadPdfBtn"),
  clearPreviewBtn: document.getElementById("clearPreviewBtn"),
  preview: document.getElementById("preview"),
  markdown: document.getElementById("markdown"),
  status: document.getElementById("status"),
  fileMeta: document.getElementById("fileMeta"),
  mdInfo: document.getElementById("mdInfo"),
  dropzone: document.getElementById("dropzone"),
  quitBtn: document.getElementById("quitBtn"),
  engineSelect: document.getElementById("engineSelect"),
  viewWordBtn: document.getElementById("viewWordBtn"),
  viewPdfBtn: document.getElementById("viewPdfBtn"),
};

let current = {
  file: null,
  html: "",
  warnings: [],
  markdown: "",
  serverMarkdown: "",
  serverMarkdownSuspect: false,
  serverMarkdownReason: "",
  previewEngine: "",
  markdownEngine: "",
  previewMode: "word", // word | pdf
  pdfUrl: "",
  pdfContentType: "",
  pdfPage: 1,
  pdfPages: 0,
  pdfMode: "",
};

function normalizedTextLengthFromHtml(html) {
  try {
    const doc = new DOMParser().parseFromString(`<div>${html || ""}</div>`, "text/html");
    const text = String(doc.body?.textContent || "")
      .replace(/\u00a0/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.length;
  } catch {
    return 0;
  }
}

function assessPandocMarkdown(md, html) {
  const text = String(md || "").replace(/\r\n/g, "\n").trim();
  if (!text) return { ok: false, reason: "Pandoc 未返回内容" };
  if (text.includes("[TABLE]")) return { ok: false, reason: "Pandoc 输出包含 [TABLE] 占位符" };

  const mdLen = text.length;
  const mdLines = text ? text.split("\n").filter((l) => l.trim()).length : 0;
  const htmlLen = normalizedTextLengthFromHtml(html);

  if (htmlLen >= 200 && mdLen <= 80) return { ok: false, reason: "Pandoc 输出过短" };
  if (htmlLen >= 600 && mdLen < Math.floor(htmlLen * 0.25)) return { ok: false, reason: "Pandoc 输出疑似丢失大量内容" };
  if (htmlLen >= 600 && mdLines <= 8) return { ok: false, reason: "Pandoc 输出行数异常偏少" };

  return { ok: true, reason: "" };
}

function toChineseNumeral(num) {
  const digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
  if (!Number.isFinite(num) || num <= 0) return "";
  if (num < 10) return digits[num];
  if (num === 10) return "十";
  if (num < 20) return `十${digits[num % 10]}`;
  const tens = Math.floor(num / 10);
  const ones = num % 10;
  return `${digits[tens]}十${ones ? digits[ones] : ""}`;
}

function headingHasPrefix(text) {
  const t = String(text || "").trim();
  return (
    /^[一二三四五六七八九十]+、/.test(t) ||
    /^（[一二三四五六七八九十]+）/.test(t) ||
    /^\(\s*[一二三四五六七八九十]+\s*\)/.test(t) ||
    /^\d+[\.\、]/.test(t)
  );
}

function applyAutoNumberingToHtml(html) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(`<div>${html || ""}</div>`, "text/html");
  const root = doc.body?.firstElementChild;
  if (!root) return html || "";

  const headings = Array.from(root.querySelectorAll("h1,h2,h3,h4,h5,h6"));
  if (!headings.length) return root.innerHTML;

  const levels = headings
    .map((h) => Number(String(h.tagName || "").slice(1)) || 0)
    .filter((n) => n >= 1 && n <= 6);
  const minLevel = levels.length ? Math.min(...levels) : 2;

  const counters = new Array(8).fill(0);
  for (const h of headings) {
    const level = Number(String(h.tagName || "").slice(1)) || 0;
    if (level < 1 || level > 6) continue;

    const idx = Math.max(0, level - minLevel);
    counters[idx] += 1;
    for (let j = idx + 1; j < counters.length; j += 1) counters[j] = 0;

    const text = h.textContent || "";
    if (headingHasPrefix(text)) continue;

    let prefix = "";
    if (idx === 0) prefix = `${toChineseNumeral(counters[idx])}、`;
    else if (idx === 1) prefix = `（${toChineseNumeral(counters[idx])}）`;
    else prefix = `${counters[idx]}.`;

    if (prefix) h.insertBefore(doc.createTextNode(prefix), h.firstChild);
  }

  return root.innerHTML;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value.toFixed(value < 10 && idx > 0 ? 1 : 0)} ${units[idx]}`;
}

function setStatus(type, text) {
  els.status.className = "status";
  if (type) els.status.classList.add(`status--${type}`);
  els.status.textContent = text;
}

function setFileMeta(file) {
  if (!file) {
    els.fileMeta.textContent = "";
    return;
  }
  els.fileMeta.textContent = `${file.name} · ${formatBytes(file.size)}`;
}

function resetOutput() {
  current.html = "";
  current.warnings = [];
  current.markdown = "";
  current.serverMarkdown = "";
  current.serverMarkdownSuspect = false;
  current.serverMarkdownReason = "";
  current.previewEngine = "";
  current.markdownEngine = "";
  current.previewMode = "word";
  if (current.pdfUrl) URL.revokeObjectURL(current.pdfUrl);
  current.pdfUrl = "";
  current.pdfContentType = "";
  current.pdfPage = 1;
  current.pdfPages = 0;
  current.pdfMode = "";
  els.markdown.value = "";
  els.mdInfo.textContent = "";
  els.convertBtn.disabled = true;
  els.copyBtn.disabled = true;
  els.downloadBtn.disabled = true;
  if (els.downloadPdfBtn) els.downloadPdfBtn.disabled = true;
  els.clearPreviewBtn.disabled = true;
  els.preview.innerHTML = '<div class="placeholder">上传 .docx 后在这里预览内容</div>';
  els.preview.classList.remove("preview--pdf");
  els.viewWordBtn?.classList.add("is-active");
  els.viewPdfBtn?.classList.remove("is-active");
}

function isDocx(file) {
  const name = (file?.name || "").toLowerCase();
  return name.endsWith(".docx");
}

function sanitizeHtml(html) {
  function normalizeOfficeHtml(input) {
    let s = String(input || "");
    // Unwrap list markers that Word often hides inside conditional blocks.
    s = s.replace(/<!--\s*\[if !supportLists\]\s*-->([\s\S]*?)<!--\s*\[endif\]\s*-->/gi, "$1");
    s = s.replace(/<!--\s*\[if !supportLists\]\s*>([\s\S]*?)<!\s*\[endif\]\s*-->/gi, "$1");
    s = s.replace(/<!\s*\[if !supportLists\]\s*>([\s\S]*?)<!\s*\[endif\]\s*>/gi, "$1");

    // Drop other Office conditional blocks (usually XML/VML).
    s = s.replace(/<!--\s*\[if [^\]]+\]\s*-->([\s\S]*?)<!--\s*\[endif\]\s*-->/gi, "");
    s = s.replace(/<!--\s*\[if [^\]]+\]\s*>([\s\S]*?)<!\s*\[endif\]\s*-->/gi, "");
    s = s.replace(/<!\s*\[if [^\]]+\]\s*>([\s\S]*?)<!\s*\[endif\]\s*>/gi, "");

    s = s.replace(/<\/?o:p\b[^>]*>/gi, "");
    return s;
  }

  const doc = new DOMParser().parseFromString(normalizeOfficeHtml(html), "text/html");
  const forbidden = ["script", "style", "link", "meta", "iframe", "object", "embed", "base"];
  for (const tag of forbidden) {
    doc.querySelectorAll(tag).forEach((el) => el.remove());
  }
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes || [])) {
      const name = String(attr.name || "").toLowerCase();
      if (name.startsWith("on")) el.removeAttribute(attr.name);
    }
  });
  return doc.body?.innerHTML || "";
}

function normalizeListLevels(html) {
  const doc = new DOMParser().parseFromString(`<div>${String(html || "")}</div>`, "text/html");
  const root = doc.body?.firstElementChild;
  if (!root) return String(html || "");

  function prevMeaningfulSibling(el) {
    let node = el?.previousElementSibling;
    while (node) {
      const text = (node.textContent || "").replace(/\u00a0/g, " ").trim();
      if (text) return node;
      node = node.previousElementSibling;
    }
    return null;
  }

  function looksLikeParentItem(text) {
    const t = String(text || "").replace(/\u00a0/g, " ").trim();
    if (!t) return false;
    // Examples: "1. xxx", "1、xxx", "一、xxx", "（一）xxx"
    if (/^\d+[\.\、]\s*\S+/.test(t)) return true;
    if (/^[一二三四五六七八九十]+、\s*\S+/.test(t)) return true;
    if (/^（[一二三四五六七八九十]+）\s*\S+/.test(t)) return true;
    return false;
  }

  const ols = Array.from(root.querySelectorAll("ol"));
  for (const ol of ols) {
    // Already nested: keep native nesting rules.
    if (ol.closest("li")) continue;

    const prev = prevMeaningfulSibling(ol);
    if (!prev) continue;

    const prevText = prev.textContent || "";
    if (looksLikeParentItem(prevText)) {
      ol.setAttribute("data-list-level", "2");
    }
  }

  return root.innerHTML;
}

async function requestConvert(file, engine) {
  const form = new FormData();
  form.append("file", file, file.name);
  let res;
  try {
    res = await fetch(`/api/convert?engine=${encodeURIComponent(engine)}`, { method: "POST", body: form });
  } catch {
    throw new Error("无法连接本地服务（请用 .app 打开，或运行 python3 scripts/run_server.py 启动）");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error || `转换失败（HTTP ${res.status}）`;
    const detail = data?.detail ? `：${String(data.detail)}` : "";
    throw new Error(`${msg}${detail}`);
  }
  return data;
}

async function requestPdf(file, opts = {}) {
  const form = new FormData();
  form.append("file", file, file.name);
  const forcePdf = Boolean(opts?.forcePdf);
  const download = Boolean(opts?.download);
  const qs = new URLSearchParams();
  if (forcePdf) qs.set("forcePdf", "1");
  if (download) qs.set("download", "1");
  const url = qs.toString() ? `/api/pdf?${qs.toString()}` : "/api/pdf";
  let res;
  try {
    res = await fetch(url, { method: "POST", body: form });
  } catch {
    throw new Error("无法连接本地服务（请用 .app 打开，或运行 python3 scripts/run_server.py 启动）");
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const msg = data?.error || `生成 PDF 失败（HTTP ${res.status}）`;
    const detail = data?.detail ? `：${String(data.detail)}` : "";
    throw new Error(`${msg}${detail}`);
  }
  const previewMode = String(res.headers.get("X-Word2MD-Preview-Mode") || "").trim();
  const pdfPages = Number(res.headers.get("X-Word2MD-Pdf-Pages") || "0") || 0;
  let contentType = String(res.headers.get("Content-Type") || "").toLowerCase();
  let blob = await res.blob();
  if (!blob || blob.size <= 0) throw new Error("生成预览失败：返回内容为空");

  async function sniffBlobType(b) {
    try {
      const buf = await b.slice(0, 32).arrayBuffer();
      const u = new Uint8Array(buf);
      const asText = String.fromCharCode(...Array.from(u.slice(0, 12)));
      if (asText.startsWith("%PDF-")) return "application/pdf";
      if (u.length >= 8 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return "image/png";
      if (u.length >= 3 && u[0] === 0xff && u[1] === 0xd8 && u[2] === 0xff) return "image/jpeg";
      if (asText.startsWith("GIF87a") || asText.startsWith("GIF89a")) return "image/gif";
      if (u.length >= 4 && ((u[0] === 0x49 && u[1] === 0x49 && u[2] === 0x2a && u[3] === 0x00) || (u[0] === 0x4d && u[1] === 0x4d && u[2] === 0x00 && u[3] === 0x2a)))
        return "image/tiff";
      if (u.length >= 12 && asText.startsWith("RIFF") && String.fromCharCode(...Array.from(u.slice(8, 12))) === "WEBP") return "image/webp";
      const t = String.fromCharCode(...Array.from(u)).toLowerCase();
      if (t.includes("<html") || t.includes("<!doctype html")) return "text/html";
    } catch {}
    return "";
  }

  if (!contentType || contentType === "application/octet-stream") {
    const guessed = await sniffBlobType(blob);
    if (guessed) contentType = guessed;
  }
  if (contentType && blob.type !== contentType) {
    blob = new Blob([blob], { type: contentType });
  }

  return { url: URL.createObjectURL(blob), contentType: contentType || blob.type || "", previewMode, pdfPages, blob };
}

function setMarkdownInfo(text) {
  if (!els.mdInfo) return;
  els.mdInfo.textContent = String(text || "");
}

function renderPreview() {
  if (current.previewMode === "pdf") {
    els.preview.classList.add("preview--pdf");
    if (current.pdfUrl) {
      const ct = String(current.pdfContentType || "").toLowerCase();
      if (ct.includes("pdf")) {
        const page = Number(current.pdfPage || 1) || 1;
        const src = `${current.pdfUrl}#page=${page}`;
        const total = Number(current.pdfPages || 0) || 0;
        const maxAttr = total > 0 ? `max="${total}"` : "";
        const totalLabel = total > 0 ? ` / ${total}` : "";
        els.preview.innerHTML = `
          <div class="pdf-viewer">
            <div class="pdf-toolbar">
              <button class="btn btn--secondary btn--small" type="button" data-pdf-action="prev">上一页</button>
              <span class="pdf-toolbar__text">第</span>
              <input class="pdf-page" type="number" min="1" step="1" value="${page}" ${maxAttr} data-pdf-action="page" />
              <span class="pdf-toolbar__text">页${totalLabel}</span>
              <button class="btn btn--secondary btn--small" type="button" data-pdf-action="next">下一页</button>
              <a class="btn btn--secondary btn--small" href="${current.pdfUrl}" target="_blank" rel="noopener">新标签打开</a>
            </div>
            <iframe class="pdf-frame" src="${src}" title="PDF 预览"></iframe>
          </div>
        `;
        const toolbar = els.preview.querySelector(".pdf-toolbar");
        const input = els.preview.querySelector(".pdf-page");
        const setPage = (next) => {
          const n = Math.max(1, Number(next || 1) || 1);
          current.pdfPage = n;
          if (input) input.value = String(n);
          const frame = els.preview.querySelector(".pdf-frame");
          if (frame) frame.src = `${current.pdfUrl}#page=${n}`;
        };
        toolbar?.addEventListener("click", (e) => {
          const t = e.target;
          const action = t?.getAttribute?.("data-pdf-action") || "";
          if (action === "prev") setPage((current.pdfPage || 1) - 1);
          if (action === "next") setPage((current.pdfPage || 1) + 1);
        });
        input?.addEventListener("change", () => setPage(input.value));
      } else if (ct.includes("html")) {
        els.preview.innerHTML = `<iframe class="pdf-frame" src="${current.pdfUrl}" title="多页预览"></iframe>`;
      } else {
        els.preview.innerHTML = `<img class="pdf-frame" src="${current.pdfUrl}" alt="预览图片" />`;
      }
    } else {
      els.preview.innerHTML = '<div class="placeholder">PDF 预览准备中…</div>';
    }
    return;
  }
  els.preview.classList.remove("preview--pdf");
  els.preview.innerHTML = current.html || '<div class="placeholder">未解析出可预览内容</div>';
}

function setPreviewMode(mode) {
  const next = mode === "pdf" ? "pdf" : "word";
  current.previewMode = next;
  if (els.viewWordBtn && els.viewPdfBtn) {
    els.viewWordBtn.classList.toggle("is-active", next === "word");
    els.viewPdfBtn.classList.toggle("is-active", next === "pdf");
  }
  renderPreview();
}

async function ensurePdfReady() {
  if (!current.file) throw new Error("请先上传 .docx");
  if (current.pdfUrl) return;
  const { url, contentType, previewMode, pdfPages } = await requestPdf(current.file, { forcePdf: true });
  if (current.file) {
    current.pdfUrl = url;
    current.pdfContentType = contentType;
    current.pdfPage = 1;
    current.pdfMode = previewMode || "";
    current.pdfPages = pdfPages || 0;
  }
}

async function prepareMarkdownForEngine(file, engine) {
  const desired = String(engine || "pandoc").trim();
  current.markdownEngine = desired;
  current.serverMarkdown = "";
  current.serverMarkdownSuspect = false;
  current.serverMarkdownReason = "";
  if (desired === "pandoc") {
    setMarkdownInfo("Markdown：Pandoc（准备中…）");
    try {
      const mdData = await requestConvert(file, "pandoc");
      if (current.file !== file) return;
      current.serverMarkdown = typeof mdData?.markdown === "string" ? mdData.markdown : "";
      const check = assessPandocMarkdown(current.serverMarkdown, current.html);
      current.serverMarkdownSuspect = !check.ok;
      current.serverMarkdownReason = check.reason || "";
      if (current.serverMarkdown && !current.serverMarkdownSuspect) {
        setMarkdownInfo("Markdown：Pandoc（已就绪）");
      } else if (current.serverMarkdownSuspect) {
        setMarkdownInfo("Markdown：Pandoc（可能不完整，将自动回退为离线转换）");
      } else {
        setMarkdownInfo("Markdown：Pandoc（未返回内容）");
      }
    } catch (err) {
      if (current.file !== file) return;
      setMarkdownInfo("Markdown：Pandoc 不可用（将使用离线转换）");
      console.warn(err);
    }
  } else {
    setMarkdownInfo("Markdown：离线（前端转换）");
  }
}

async function renderDocxPreview(file) {
  if (!file) return;
  if (!isDocx(file)) {
    throw new Error("仅支持 .docx（不支持老的 .doc）");
  }

  setStatus("busy", "正在生成预览…");
  els.convertBtn.disabled = true;
  els.clearPreviewBtn.disabled = true;

  // Prefer Pandoc HTML for better numbering/table fidelity; fallback to textutil.
  const data = await requestConvert(file, "auto");
  current.previewEngine = String(data?.engine || "auto");

  const html = String(data?.html || "");
  const normalized = applyAutoNumberingToHtml(html);
  const sanitized = sanitizeHtml(normalized);
  const leveled = normalizeListLevels(sanitized);

  current.html = leveled;
  current.warnings = data?.warnings || [];
  renderPreview();

  // If preview used pandoc and returned markdown, reuse it.
  if (current.previewEngine === "pandoc" && typeof data?.markdown === "string") {
    current.serverMarkdown = data.markdown;
    const check = assessPandocMarkdown(current.serverMarkdown, current.html);
    current.serverMarkdownSuspect = !check.ok;
    current.serverMarkdownReason = check.reason || "";
  }

  // Prepare Markdown for chosen engine.
  await prepareMarkdownForEngine(file, els.engineSelect?.value || "pandoc");

  const warningCount = current.warnings.length;
  const warningText = warningCount ? `（解析警告 ${warningCount} 条）` : "";
  const mdLabel = current.markdownEngine === "pandoc" ? "Pandoc" : "离线";
  const previewLabel = current.previewEngine === "pandoc" ? "Pandoc" : "textutil";
  setStatus("ok", `预览已生成（Word 预览：${previewLabel}；Markdown：${mdLabel}）${warningText}`);

  els.convertBtn.disabled = false;
  els.clearPreviewBtn.disabled = false;
  if (els.downloadPdfBtn) els.downloadPdfBtn.disabled = false;
}

function toMarkdown(html) {
  function cleanupText(text) {
    return String(text || "")
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+/g, " ")
      .replace(/\s+\n/g, "\n")
      .trim();
  }

  function escapeTableCell(text) {
    return cleanupText(text).replace(/\|/g, "\\|").replace(/\n+/g, "<br>");
  }

  function tableHasComplexStructure(table) {
    if (!table) return false;
    if (table.querySelector("h1,h2,h3,h4,h5,h6,ol,ul")) return true;
    const cells = table.querySelectorAll("td,th");
    for (const cell of cells) {
      const colspan = Number(cell.getAttribute("colspan") || "1");
      const rowspan = Number(cell.getAttribute("rowspan") || "1");
      if (colspan > 1 || rowspan > 1) return true;
    }
    return false;
  }

  function dedupeConsecutiveBlocks(md) {
    const blocks = String(md || "")
      .replace(/\r\n/g, "\n")
      .trim()
      .split(/\n{2,}/);
    const out = [];
    let lastNorm = "";
    for (const block of blocks) {
      const norm = block.trim().replace(/\s+/g, " ");
      if (norm && norm === lastNorm && norm.length > 40) continue;
      out.push(block.trimEnd());
      if (norm) lastNorm = norm;
    }
    return out.join("\n\n").trimEnd() + "\n";
  }

  function stripTrailingPageNumber(md) {
    const text = String(md || "").replace(/\r\n/g, "\n").trimEnd();
    if (text.length < 200) return text + "\n";
    const lines = text.split("\n");
    let i = lines.length - 1;
    while (i >= 0 && !lines[i].trim()) i -= 1;
    if (i >= 0 && /^#?\s*\d{1,3}\s*$/.test(lines[i])) {
      lines.splice(i, 1);
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  function boldMarkdownHeadings(md) {
    return String(md || "").replace(/^(#{1,6})\s+(.+?)\s*$/gm, (_m, hashes, title) => {
      const t = String(title || "").trim();
      if (!t) return `${hashes}`;
      if (/^\*\*.*\*\*$/.test(t)) return `${hashes} ${t}`;
      if (t.includes("**")) return `${hashes} ${t}`;
      return `${hashes} **${t}**`;
    });
  }

  function tableToPipeMarkdown(table) {
    const rows = Array.from(table.querySelectorAll("tr"));
    if (!rows.length) return "";

    const maxCols = rows.reduce((max, tr) => {
      const cells = Array.from(tr.querySelectorAll("th,td"));
      const cols = cells.reduce((sum, c) => sum + Math.max(1, Number(c.getAttribute("colspan") || "1")), 0);
      return Math.max(max, cols);
    }, 0);
    if (!maxCols) return "";

    const rowspans = new Array(maxCols).fill(null);
    const grid = [];

    for (const tr of rows) {
      const cells = Array.from(tr.querySelectorAll("th,td"));
      const outRow = new Array(maxCols).fill("");

      let cellIdx = 0;
      for (let col = 0; col < maxCols; ) {
        const span = rowspans[col];
        if (span) {
          outRow[col] = span.text;
          span.remaining -= 1;
          if (span.remaining <= 0) rowspans[col] = null;
          col += 1;
          continue;
        }

        const cell = cells[cellIdx++];
        if (!cell) {
          col += 1;
          continue;
        }

        const text = cleanupText(cell.textContent || "");
        const colspan = Math.max(1, Number(cell.getAttribute("colspan") || "1"));
        const rowspan = Math.max(1, Number(cell.getAttribute("rowspan") || "1"));

        outRow[col] = text;
        for (let i = 1; i < colspan && col + i < maxCols; i += 1) outRow[col + i] = "";
        if (rowspan > 1) {
          for (let i = 0; i < colspan && col + i < maxCols; i += 1) {
            rowspans[col + i] = { remaining: rowspan - 1, text: i === 0 ? text : "" };
          }
        }
        col += colspan;
      }
      grid.push(outRow);
    }

    const header = grid[0].map(escapeTableCell);
    const body = grid.slice(1).map((r) => r.map(escapeTableCell));
    const sep = new Array(maxCols).fill("---");

    const lines = [];
    lines.push(`| ${header.join(" | ")} |`);
    lines.push(`| ${sep.join(" | ")} |`);
    for (const r of body) lines.push(`| ${r.join(" | ")} |`);
    return lines.join("\n") + "\n";
  }

  function layoutTableToMarkdown(table) {
    const rows = Array.from(table.querySelectorAll("tr"));
    const chunks = [];

    function pushChunk(text) {
      const t = String(text || "").trim();
      if (!t) return;
      chunks.push(t);
    }

    for (const tr of rows) {
      const cells = Array.from(tr.querySelectorAll("th,td"));
      const nonEmptyCells = cells
        .map((c) => cleanupText(c.textContent || ""))
        .filter((t) => t);

      if (!nonEmptyCells.length) continue;

      const hasRich = cells.some((c) => c.querySelector("h1,h2,h3,h4,h5,h6,ol,ul,table,pre,code"));

      if (nonEmptyCells.length === 1 && !hasRich && nonEmptyCells[0].length <= 30) {
        const title = nonEmptyCells[0];
        if (/^\d{1,3}$/.test(title)) continue;
        if (/^第?\s*\d+\s*页$/.test(title)) continue;
        pushChunk(`## ${title}`);
        continue;
      }

      const metaLike =
        !hasRich &&
        nonEmptyCells.length >= 2 &&
        nonEmptyCells.length <= 8 &&
        nonEmptyCells.every((t) => t.length <= 60);

      if (metaLike) {
        const items = [];
        for (let i = 0; i < nonEmptyCells.length; i += 2) {
          const key = nonEmptyCells[i];
          const val = nonEmptyCells[i + 1];
          if (val) items.push(`- ${key} ${val}`);
          else items.push(`- ${key}`);
        }
        pushChunk(items.join("\n"));
        continue;
      }

      const cellMarkdown = cells
        .map((cell) => blockFromChildren(cell).trim())
        .filter((md) => md);

      if (!cellMarkdown.length) continue;

      const longest = cellMarkdown.reduce((max, md) => Math.max(max, md.length), 0);
      const filtered =
        hasRich && longest >= 200
          ? cellMarkdown.filter((md) => md.length > 20 || /\n/.test(md))
          : cellMarkdown;

      for (const md of filtered) pushChunk(md);
    }

    return chunks.join("\n\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  }

  function escapeInline(text) {
    const t = String(text || "");
    return t.replace(/\\/g, "\\\\").replace(/`/g, "\\`");
  }

  function inlineFromNode(node) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) return escapeInline(node.nodeValue || "");
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node;
    const tag = el.tagName.toLowerCase();

    if (tag === "br") return "\n";
    if (tag === "strong" || tag === "b") return `**${inlineFromChildren(el)}**`;
    if (tag === "em" || tag === "i") return `*${inlineFromChildren(el)}*`;
    if (tag === "code") return `\`${escapeInline(el.textContent || "")}\``;
    if (tag === "a") {
      const href = el.getAttribute("href") || "";
      const text = inlineFromChildren(el).trim() || href;
      return href ? `[${text}](${href})` : text;
    }
    if (tag === "img") {
      const src = el.getAttribute("src") || "";
      const alt = el.getAttribute("alt") || "";
      return src ? `![${alt}](${src})` : "";
    }
    return inlineFromChildren(el);
  }

  function inlineFromChildren(el) {
    return Array.from(el.childNodes || [])
      .map((n) => inlineFromNode(n))
      .join("")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/[ \t]{2,}/g, " ");
  }

  function blockFromNode(node, indent = "") {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      const t = cleanupText(node.nodeValue || "");
      return t ? indent + escapeInline(t) + "\n\n" : "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node;
    const tag = el.tagName.toLowerCase();

    if (/^h[1-6]$/.test(tag)) {
      const level = Number(tag.slice(1));
      const title = cleanupText(inlineFromChildren(el));
      if (!title) return "";
      return `${"#".repeat(level)} ${title}\n\n`;
    }
    if (tag === "p") {
      const t = cleanupText(inlineFromChildren(el));
      return t ? `${t}\n\n` : "";
    }
    if (tag === "pre") {
      const code = (el.textContent || "").replace(/\r\n/g, "\n").replace(/\n$/, "");
      return `\n\`\`\`\n${code}\n\`\`\`\n\n`;
    }
    if (tag === "blockquote") {
      const inner = blockFromChildren(el, indent).trimEnd();
      if (!inner) return "";
      return inner
        .split("\n")
        .map((l) => (l ? `> ${l}` : ">"))
        .join("\n")
        .trimEnd()
        .concat("\n\n");
    }
    if (tag === "hr") return "---\n\n";
    if (tag === "ul" || tag === "ol") return listToMarkdown(el, indent);
    if (tag === "table") {
      if (tableHasComplexStructure(el)) return "\n" + layoutTableToMarkdown(el) + "\n";
      return "\n" + tableToPipeMarkdown(el) + "\n";
    }

    // 容器/未知标签：按块级递归
    return blockFromChildren(el, indent);
  }

  function blockFromChildren(el, indent = "") {
    return Array.from(el.childNodes || [])
      .map((n) => blockFromNode(n, indent))
      .join("")
      .replace(/\n{3,}/g, "\n\n");
  }

  function listToMarkdown(listEl, indent = "") {
    const ordered = listEl.tagName.toLowerCase() === "ol";
    const start = Number(listEl.getAttribute("start") || "1");
    let index = start;
    const lines = [];
    for (const li of Array.from(listEl.children || [])) {
      if (li.tagName?.toLowerCase() !== "li") continue;
      const marker = ordered ? `${index}. ` : "- ";
      index += 1;
      const content = blockFromChildren(li, indent + "  ").trim().replace(/\n{3,}/g, "\n\n");
      const firstLine = content.split("\n")[0] || "";
      const rest = content.split("\n").slice(1);
      lines.push(`${indent}${marker}${firstLine}`.trimEnd());
      for (const l of rest) lines.push(l ? `${indent}  ${l}` : "");
      lines.push("");
    }
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n\n";
  }

  const htmlWithNumbering = applyAutoNumberingToHtml(html || "");
  const doc = new DOMParser().parseFromString(`<div>${htmlWithNumbering}</div>`, "text/html");
  const root = doc.body?.firstElementChild;
  let md = root ? blockFromChildren(root).trimEnd() + "\n" : "";
  md = md.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
  md = dedupeConsecutiveBlocks(md);
  md = stripTrailingPageNumber(md);
  md = boldMarkdownHeadings(md);
  return md;
}

async function handleFile(file) {
  current.file = file;
  els.fileLabel.textContent = file ? file.name : "选择 .docx 文件";
  setFileMeta(file);
  els.mdInfo.textContent = "";
  els.markdown.value = "";
  current.markdown = "";
  els.copyBtn.disabled = true;
  els.downloadBtn.disabled = true;

  try {
    await renderDocxPreview(file);
  } catch (err) {
    resetOutput();
    setFileMeta(file);
    els.fileLabel.textContent = file ? file.name : "选择 .docx 文件";
    setStatus("err", err?.message || "解析失败");
  }
}

function updateMarkdownUI(md) {
  els.markdown.value = md;
  els.copyBtn.disabled = !md;
  els.downloadBtn.disabled = !md;
  const lines = md ? md.split("\n").length : 0;
  const chars = md ? md.length : 0;
  els.mdInfo.textContent = md ? `${lines} 行 · ${chars} 字符` : "";
}

async function copyMarkdown() {
  const text = els.markdown.value || "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    setStatus("ok", "已复制 Markdown 到剪贴板");
  } catch {
    els.markdown.focus();
    els.markdown.select();
    document.execCommand("copy");
    setStatus("ok", "已复制 Markdown（兼容模式）");
  }
}

function downloadMarkdown() {
  const md = els.markdown.value || "";
  if (!md) return;
  const name = (current.file?.name || "document.docx").replace(/\.docx$/i, "");
  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.md`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function clearAll() {
  els.fileInput.value = "";
  current.file = null;
  els.fileLabel.textContent = "选择 .docx 文件";
  setFileMeta(null);
  setStatus(null, "等待上传");
  resetOutput();
}

async function detectBackend() {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (!res.ok) return false;
    const data = await res.json().catch(() => ({}));
    const engines = data?.engines || {};
    if (els.engineSelect) {
      const hasPandoc = Boolean(engines?.pandoc);
      const hasTextutil = Boolean(engines?.textutil);
      Array.from(els.engineSelect.options || []).forEach((opt) => {
        if (opt.value === "pandoc") opt.disabled = !hasPandoc;
        if (opt.value === "textutil") opt.disabled = !hasTextutil;
      });
      const selected = String(els.engineSelect.value || "").trim();
      if (selected === "pandoc" && !hasPandoc && hasTextutil) {
        els.engineSelect.value = "textutil";
      } else if (selected === "textutil" && !hasTextutil && hasPandoc) {
        els.engineSelect.value = "pandoc";
      }
    }
    return Boolean(data?.ok);
  } catch {
    return false;
  }
}

els.fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  await handleFile(file);
});

els.convertBtn.addEventListener("click", () => {
  if (!current.html) {
    setStatus("err", "请先上传并解析 .docx");
    return;
  }
  try {
    setStatus("busy", "正在转换为 Markdown…");
    els.convertBtn.disabled = true;
    const desired = String(els.engineSelect?.value || "pandoc").trim();
    let md = "";
    let used = desired;
    if (desired === "pandoc" && current.serverMarkdown) {
      if (current.serverMarkdownSuspect) {
        md = toMarkdown(current.html);
        used = "textutil";
      } else {
        md = current.serverMarkdown;
      }
    } else {
      md = toMarkdown(current.html);
      used = "textutil";
    }
    current.markdown = md;
    updateMarkdownUI(md);
    if (desired === "pandoc" && used !== "pandoc") {
      const reason = current.serverMarkdownReason ? `：${current.serverMarkdownReason}` : "";
      setStatus("ok", `Markdown 已生成（Pandoc 输出不完整，已回退为离线转换${reason}）`);
    } else {
      setStatus("ok", "Markdown 已生成");
    }
  } catch (err) {
    setStatus("err", err?.message || "转换失败");
  } finally {
    els.convertBtn.disabled = !current.html;
  }
});

els.copyBtn.addEventListener("click", copyMarkdown);
els.downloadBtn.addEventListener("click", downloadMarkdown);
els.clearPreviewBtn.addEventListener("click", clearAll);

els.quitBtn?.addEventListener("click", async () => {
  try {
    await fetch("/api/shutdown", { method: "POST" });
    setStatus("ok", "已退出本地服务（可关闭此页面）");
  } catch {
    setStatus("err", "退出失败（请手动关闭程序进程）");
  }
});

// 拖拽上传
["dragenter", "dragover"].forEach((type) => {
  els.dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropzone.classList.add("is-dragover");
  });
});
["dragleave", "drop"].forEach((type) => {
  els.dropzone.addEventListener(type, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropzone.classList.remove("is-dragover");
  });
});
els.dropzone.addEventListener("drop", async (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  await handleFile(file);
});

els.dropzone.addEventListener("click", (e) => {
  const target = e?.target;
  if (target?.closest?.("label.file")) return;
  els.fileInput.click();
});

// 启动默认状态
resetOutput();

detectBackend().then((ok) => {
  if (els.quitBtn) els.quitBtn.hidden = !ok;
});

els.viewWordBtn?.addEventListener("click", () => {
  setPreviewMode("word");
});

els.viewPdfBtn?.addEventListener("click", async () => {
  try {
    setPreviewMode("pdf");
    setStatus("busy", "正在生成 PDF 预览…");
    await ensurePdfReady();
    renderPreview();
    const ct = String(current.pdfContentType || "").toLowerCase();
    const label = ct.includes("pdf") ? "PDF" : ct.includes("html") ? "多页" : "图片（可能仅第一页）";
    const mode = current.pdfMode ? ` · ${current.pdfMode}` : "";
    const pages = current.pdfPages ? ` · ${current.pdfPages} 页` : "";
    setStatus("ok", `${label} 预览已就绪（可用于与原文件对照${mode}${pages}）`);
  } catch (err) {
    setPreviewMode("word");
    setStatus("err", err?.message || "生成 PDF 预览失败");
  }
});

els.downloadPdfBtn?.addEventListener("click", async () => {
  try {
    if (!current.file) throw new Error("请先上传 .docx");
    setStatus("busy", "正在生成并下载 PDF…");
    const { blob, pdfPages, previewMode } = await requestPdf(current.file, { forcePdf: true, download: true });
    const name = (current.file?.name || "document.docx").replace(/\.docx$/i, "");
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${name}.pdf`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    const pages = pdfPages ? `（${pdfPages} 页）` : "";
    const mode = previewMode ? ` · ${previewMode}` : "";
    setStatus("ok", `PDF 已下载${pages}${mode}`);
  } catch (err) {
    setStatus("err", err?.message || "下载失败");
  }
});

els.engineSelect?.addEventListener("change", async () => {
  if (!current.file) return;
  await prepareMarkdownForEngine(current.file, els.engineSelect?.value || "pandoc");
});
