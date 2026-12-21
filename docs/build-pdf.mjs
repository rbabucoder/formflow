// Builds a PDF from a Markdown file in docs/ using headless Chrome (no npm dependencies).
// Usage: node docs/build-pdf.mjs [docs/Some-Guide.md]   (default: docs/FormFlow-Guide.md; npm run docs:pdf builds all guides)
// The cover subtitle can be set in the Markdown with <!-- subtitle: ... -->
// Set CHROME_PATH if Chrome is not in the default Windows location.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DOCS = dirname(fileURLToPath(import.meta.url));
const SRC = process.argv[2] ? join(process.cwd(), process.argv[2]) : join(DOCS, 'FormFlow-Guide.md');
const OUT = SRC.replace(/\.md$/i, '.pdf');
const CHROME =
  process.env.CHROME_PATH ||
  ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH.');

/* ───────── minimal Markdown → HTML (the subset this guide uses) ───────── */

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function inline(text) {
  const codes = [];
  let t = text.replace(/`([^`]+)`/g, (_, c) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  t = esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*?)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '<a href="$2">$1</a>');
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[Number(i)]);
}

function imageTag(alt, src) {
  const file = join(DOCS, src);
  const mime = extname(file) === '.png' ? 'image/png' : 'image/jpeg';
  const data = readFileSync(file).toString('base64');
  return `<figure><img src="data:${mime};base64,${data}" alt="${esc(alt)}"><figcaption>${esc(alt)}</figcaption></figure>`;
}

const LIST_RE = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

/** Parses consecutive list lines (with nesting by indentation) starting at i. */
function parseList(lines, i) {
  const items = [];
  const baseIndent = lines[i].match(LIST_RE)[1].length;
  const ordered = /\d+\./.test(lines[i].match(LIST_RE)[2]);
  while (i < lines.length) {
    const m = lines[i].match(LIST_RE);
    if (!m || m[1].length < baseIndent) break;
    if (m[1].length > baseIndent) {
      const [sub, next] = parseList(lines, i);
      items[items.length - 1].children.push(sub);
      i = next;
      continue;
    }
    items.push({ text: m[3], children: [] });
    i++;
  }
  const tag = ordered ? 'ol' : 'ul';
  return [`<${tag}>${items.map((it) => `<li>${inline(it.text)}${it.children.join('')}</li>`).join('')}</${tag}>`, i];
}

function markdown(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const toc = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const buf = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) buf.push(lines[i]);
      i++;
      out.push(`<pre class="lang-${esc(lang || 'text')}"><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      const level = h[1].length;
      const html = inline(h[2]);
      const id = slug(h[2]);
      if (level === 2) toc.push({ id, html });
      out.push(`<h${level} id="${id}">${html}</h${level}>`);
      i++;
      continue;
    }
    if (/^---+\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    const img = line.match(/^!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (img) {
      out.push(imageTag(img[1], img[2]));
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      const buf = [];
      for (; i < lines.length && lines[i].startsWith('>'); i++) buf.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }
    if (line.trim().startsWith('|')) {
      const rows = [];
      for (; i < lines.length && lines[i].trim().startsWith('|'); i++) rows.push(lines[i].trim());
      const cells = (r) => r.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim());
      const [head, , ...body] = rows;
      out.push(
        `<table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body
          .map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`,
      );
      continue;
    }
    if (LIST_RE.test(line)) {
      const [html, next] = parseList(lines, i);
      out.push(html);
      i = next;
      continue;
    }
    const buf = [];
    for (; i < lines.length && lines[i].trim() && !/^(#|```|>|\||!\[|---)/.test(lines[i].trim()) && !LIST_RE.test(lines[i]); i++) buf.push(lines[i].trim());
    out.push(`<p>${inline(buf.join(' '))}</p>`);
  }
  return { html: out.join('\n'), toc };
}

/* ───────── page ───────── */

const md = readFileSync(SRC, 'utf8');
const title = md.match(/^#\s+(.*)$/m)[1];
const body = md.replace(/^#\s+.*\n/, '').replace(/<!--[\s\S]*?-->\n?/g, ''); // the cover shows the title
const subtitle =
  /<!--\s*subtitle:\s*([\s\S]*?)-->/.exec(md)?.[1]?.trim() ??
  'Form builder with embeddable widget, domain verification, responses management and webhooks: every feature and every step in one place.';
const { html, toc } = markdown(body);
const built = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

const page = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4; margin: 18mm 16mm 20mm; }
* { box-sizing: border-box; }
body { font-family: 'Segoe UI', system-ui, -apple-system, Roboto, Arial, sans-serif; color: #1f2937; font-size: 10.5pt; line-height: 1.55; margin: 0; }
.cover { height: 250mm; display: flex; flex-direction: column; justify-content: center; break-after: page; }
.cover .mark { width: 64px; height: 64px; border-radius: 16px; background: #4f46e5; color: #fff; font-size: 34px; font-weight: 700; display: grid; place-items: center; margin-bottom: 28px; }
.cover h1 { font-size: 34pt; margin: 0 0 8px; color: #111827; letter-spacing: -0.5px; }
.cover .sub { font-size: 14pt; color: #4b5563; margin: 0 0 32px; max-width: 150mm; }
.cover .meta { color: #6b7280; font-size: 10pt; border-top: 2px solid #4f46e5; padding-top: 12px; width: 120mm; }
.toc { break-after: page; }
.toc h2 { break-before: auto; margin-top: 0; }
.toc ol { padding-left: 20px; font-size: 11.5pt; line-height: 2; }
.toc a { color: #1f2937; text-decoration: none; }
h2 { font-size: 18pt; color: #111827; margin: 0 0 12px; padding-bottom: 6px; border-bottom: 2px solid #4f46e5; break-before: page; break-after: avoid; }
h3 { font-size: 13pt; color: #312e81; margin: 20px 0 8px; break-after: avoid; }
p, li { orphans: 3; widows: 3; }
ul, ol { padding-left: 22px; margin: 6px 0 10px; }
li { margin: 3px 0; }
li > ul, li > ol { margin: 4px 0; }
a { color: #4338ca; }
code { font-family: Consolas, 'Cascadia Mono', ui-monospace, monospace; font-size: 9pt; background: #eef2ff; color: #3730a3; padding: 1px 5px; border-radius: 4px; }
pre { background: #f6f8fa; border: 1px solid #e5e7eb; border-left: 3px solid #4f46e5; border-radius: 6px; padding: 10px 12px; overflow: hidden; white-space: pre-wrap; word-break: break-word; break-inside: avoid; margin: 8px 0 12px; }
pre code { background: none; color: #111827; padding: 0; font-size: 8.6pt; line-height: 1.3; display: block; }
table { width: 100%; border-collapse: collapse; margin: 8px 0 14px; font-size: 9.5pt; }
th { background: #eef2ff; color: #312e81; text-align: left; font-weight: 600; }
th, td { border: 1px solid #e5e7eb; padding: 6px 8px; vertical-align: top; }
tr { break-inside: avoid; }
tbody tr:nth-child(even) td { background: #fafafa; }
blockquote { margin: 10px 0; padding: 8px 12px; background: #fffbeb; border-left: 3px solid #f59e0b; border-radius: 4px; color: #78350f; break-inside: avoid; }
figure { margin: 12px 0 16px; break-inside: avoid; text-align: center; }
figure img { max-width: 100%; max-height: 120mm; border: 1px solid #e5e7eb; border-radius: 6px; box-shadow: 0 2px 8px rgba(0,0,0,0.06); }
figcaption { font-size: 9pt; color: #6b7280; margin-top: 4px; font-style: italic; }
hr { display: none; }
strong { color: #111827; }
</style></head><body>
<section class="cover">
  <div class="mark">F</div>
  <h1>${esc(title)}</h1>
  <p class="sub">${esc(subtitle)}</p>
  <div class="meta">Prototype documentation · Generated ${built}</div>
</section>
<section class="toc"><h2>Contents</h2><ol>${toc.map((t) => `<li><a href="#${t.id}">${t.html.replace(/^\d+\.\s*/, '')}</a></li>`).join('')}</ol></section>
${html}
</body></html>`;

/* ───────── print with Chrome over CDP (for page numbers) ───────── */

const tmp = mkdtempSync(join(tmpdir(), 'ffdoc-'));
const htmlFile = join(tmp, 'guide.html');
writeFileSync(htmlFile, page);
const port = 9400 + Math.floor(Math.random() * 400);
const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmp, 'profile')}`, 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let wsUrl;
  for (let n = 0; n < 75 && !wsUrl; n++) {
    await sleep(200);
    try {
      wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page')?.webSocketDebuggerUrl;
    } catch {
      /* not up yet */
    }
  }
  if (!wsUrl) throw new Error('Chrome did not start');
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && waiting.has(m.id)) {
      waiting.get(m.id)(m);
      waiting.delete(m.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      ws.send(JSON.stringify({ id: n, method, params }));
    });

  await send('Page.enable');
  await send('Page.navigate', { url: pathToFileURL(htmlFile).href });
  await sleep(1500);
  const footer = `<div style="width:100%;font-size:8px;color:#9ca3af;padding:0 16mm;display:flex;justify-content:space-between;font-family:Segoe UI,Arial">
    <span>${esc(title)}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
  const { data } = await send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate: footer,
  });
  writeFileSync(OUT, Buffer.from(data, 'base64'));
  ws.close();
  console.log(`Wrote ${OUT}`);
} finally {
  chrome.kill();
  await sleep(500);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
