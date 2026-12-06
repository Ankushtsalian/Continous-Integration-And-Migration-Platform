// Builds CIMP-Architecture.html, and with --pdf also CIMP-Architecture.pdf, from CIMP-Architecture.md.
// Offline: the style sheet and the Mermaid bundle are taken from the current HTML file, so no
// download is needed. The PDF is printed by an installed Edge or Chrome in headless mode.
// markdown-it is installed with @vscode/vsce, a development dependency.
//
//   node scripts/build-docs.mjs [--pdf]
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import MarkdownIt from "markdown-it";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "CIMP-Architecture.md");
const target = path.join(root, "CIMP-Architecture.html");
const pdf = path.join(root, "CIMP-Architecture.pdf");

const template = readFileSync(target, "utf8");
const head = template.slice(0, template.indexOf("<body>") + "<body>".length);
const scripts = [...template.matchAll(/<script>[\s\S]*?<\/script>/g)].map(([text]) => text);
if (!head.includes("</head>") || scripts.length !== 2 || !scripts[0].includes("mermaid")) {
  throw new Error("CIMP-Architecture.html is not the expected template: it needs its style sheet, the Mermaid bundle and the page script.");
}

const CALLOUTS = {
  NOTE: ["note", "ℹ️ Note"],
  TIP: ["tip", "💡 Tip"],
  IMPORTANT: ["important", "📣 Important"],
  WARNING: ["warning", "⚠️ Warning"],
  CAUTION: ["caution", "⛔ Caution"],
};
const PILL_COLORS = { version: "#2563eb", phase: "#7c3aed", "Node.js": "#339933", network: "#dc2626", "VS Code": "#007ACC" };

/** The heading ids that GitHub makes, so that links work on GitHub and in the HTML alike. */
function slug(text, seen) {
  const base = text
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .trim()
    .replace(/ /g, "-");
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

const escapeText = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escape = (text) => escapeText(text).replace(/"/g, "&quot;");

let markdown = readFileSync(source, "utf8").replace(/\r\n/g, "\n");

// The side navigation replaces the table of contents.
markdown = markdown.replace(/<details>\n<summary><b>📑 Table of Contents<\/b><\/summary>[\s\S]*?<\/details>\n/, "");

const blocks = [...markdown.matchAll(/<div align="center">\n([\s\S]*?)\n<\/div>\n?/g)];
if (blocks.length !== 2) {
  throw new Error("CIMP-Architecture.md needs a centered title block at the start and a centered footer at the end.");
}
const [hero, footer] = blocks;

const md = new MarkdownIt({ html: true, linkify: false, typographer: false });
const seen = new Map();
md.core.ruler.push("heading_ids", (state) => {
  state.tokens.forEach((token, index) => {
    if (token.type === "heading_open") {
      token.attrSet("id", slug(state.tokens[index + 1].content, seen));
    }
  });
});
const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, index, ...rest) =>
  tokens[index].info.trim() === "mermaid"
    ? `<div class="diagram"><pre class="mermaid">${escapeText(tokens[index].content)}</pre></div>\n`
    : fence(tokens, index, ...rest);

function renderHero(text) {
  let version = "";
  const pills = [...text.matchAll(/!\[[^\]]*\]\(https:\/\/img\.shields\.io\/badge\/([^)?]+)[^)]*\)/g)].map(([, badge]) => {
    const parts = badge.split("-");
    const label = decodeURIComponent(parts[0]).replace(/_/g, " ");
    const value = decodeURIComponent(parts.slice(1, -1).join("-")).replace(/_/g, " ");
    if (label === "version") {
      version = value;
    }
    return `<span class="pill"><span class="pill-l">${escape(label)}</span><span class="pill-v" style="background:${PILL_COLORS[label] ?? "#475569"}">${escape(value)}</span></span>`;
  });
  const rest = text.replace(/^!\[.*$\n?/gm, "");
  const html = md.render(rest);
  const withPills = html.replace(/(<p><strong>[^<]*<\/strong><\/p>\n)/, `$1<p>${pills.join("\n")}</p>\n`);
  return { version, html: `<header class="hero">\n${withPills}</header>\n` };
}

function renderCallouts(html) {
  const open = (kind, after) => `<blockquote class="callout ${CALLOUTS[kind][0]}"><div class="callout-title">${CALLOUTS[kind][1]}</div>${after}`;
  return html
    .replace(/<blockquote>\n<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]<\/p>\n/g, (_, kind) => open(kind, "\n"))
    .replace(/<blockquote>\n<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\n?/g, (_, kind) => open(kind, "<p>"));
}

const top = renderHero(hero[1]);
const body = markdown.slice(hero.index + hero[0].length, footer.index);
const main = renderCallouts(md.render(body)).replace(/<p><\/p>\n/g, "");
const foot = md.render(footer[1]);

const nav = [...main.matchAll(/<h2 id="([^"]+)">([\s\S]*?)<\/h2>/g)]
  .map(([, id, title]) => `<a href="#${id}">${title}</a>`)
  .join("\n");

const page = `${head}
<nav class="side">
<div class="brand">🧠 CIMP<small>Architecture · v${escape(top.version)}</small></div>
${nav}
</nav>
<main>
${top.html}${main}<footer class="foot">
${foot}</footer>

</main>
${scripts.join("\n")}
</body>
</html>
`;
writeFileSync(target, page);
console.log(`Wrote ${path.relative(root, target)} for v${top.version}`);

if (process.argv.includes("--pdf")) {
  const browsers = [
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ];
  const browser = browsers.find((file) => existsSync(file));
  if (!browser) {
    throw new Error("No Edge or Chrome found to print the PDF.");
  }
  // A copy that asks for A4, which the browser has no option for. The HTML file itself stays as it is.
  const folder = mkdtempSync(path.join(tmpdir(), "cimp-docs-"));
  const printable = path.join(folder, "CIMP-Architecture.html");
  // Headless printing does not open collapsed sections, so they are opened here.
  writeFileSync(printable, page.replace("</head>", "<style>@page{size:A4}</style>\n</head>").replace(/<details>/g, "<details open>"));
  try {
    // The time budget lets Mermaid draw the diagrams before the page is printed.
    execFileSync(browser, [
      "--headless=new",
      "--disable-gpu",
      "--no-pdf-header-footer",
      "--virtual-time-budget=20000",
      `--print-to-pdf=${pdf}`,
      pathToFileURL(printable).href,
    ], { stdio: "ignore" });
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  console.log(`Wrote ${path.relative(root, pdf)}`);
}
