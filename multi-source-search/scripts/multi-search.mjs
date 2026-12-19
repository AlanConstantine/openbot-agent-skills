#!/usr/bin/env node
/**
 * multi-search — one-shot multi-source search/fetch CLI for the pi agent.
 *
 * Zero-dependency (node >= 18). Searches via the keyless Exa MCP server
 * (https://mcp.exa.ai/mcp) and fetches WeChat public-account articles via a
 * vendored zero-dependency fetcher.
 *
 * Usage:
 *   multi-search.mjs sources
 *   multi-search.mjs search <query> [--preset=NAME] [--domains=a,b] [--limit=N]
 *   multi-search.mjs multi <query> [--sources=a,b] [--limit=N]
 *   multi-search.mjs wechat <mp.weixin.qq.com URL> [--json] [--full]
 *
 * Presets (see `sources`):
 *   google, bing, huggingface, github, weixin, pypi, npm, all
 *
 * 社交媒体通道（X/Bluesky）已拆分到独立的 social-media-search 工具。
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FETCH_WECHAT = path.join(__dirname, "fetch_wechat_article.cjs");

const MCP_URL = "https://mcp.exa.ai/mcp";
const ADVANCED_URL = "https://mcp.exa.ai/mcp?tools=web_search_advanced_exa,web_fetch_exa";
const PROTOCOL_VERSION = "2024-11-05";
const REQUEST_TIMEOUT_MS = 60_000;

const PRESETS = {
  google: { label: "Google 及官方文档", domains: ["google.com", "ai.google.dev", "aistudio.google.com", "cloud.google.com", "developers.google.com"] },
  bing: { label: "Bing / Microsoft", domains: ["bing.com", "microsoft.com", "learn.microsoft.com"] },
  huggingface: { label: "Hugging Face", domains: ["huggingface.co"] },
  github: { label: "GitHub", domains: ["github.com", "raw.githubusercontent.com", "codeload.github.com", "objects.githubusercontent.com"] },
  weixin: { label: "微信公众号", domains: ["mp.weixin.qq.com", "weixin.qq.com", "developers.weixin.qq.com"] },
  pypi: { label: "PyPI", domains: ["pypi.org", "python.org"] },
  npm: { label: "npm", domains: ["npmjs.com", "registry.npmjs.org"] },
};
PRESETS.all = { label: "全部信息源", domains: [...new Set(Object.values(PRESETS).flatMap((p) => p.domains))] };

// --- helpers ----------------------------------------------------------------

function fail(message) {
  console.error(`错误：${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const flags = new Map();
  const positional = [];
  for (const arg of argv) {
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq === -1) flags.set(arg.slice(2), "true");
      else flags.set(arg.slice(2, eq), arg.slice(eq + 1));
    } else {
      positional.push(arg);
    }
  }
  return { flags, positional };
}


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retry a search once after a short delay; the keyless Exa MCP can be flaky. */
async function withRetry(label, fn) {
  try {
    return await fn();
  } catch (err) {
    await sleep(1500);
    try {
      return await fn();
    } catch (err2) {
      throw new Error(`${label}失败（已重试）：${err2.message ?? err.message}`);
    }
  }
}

function stripExcludes(domains) {
  const includes = [];
  const excludes = [];
  for (const raw of domains) {
    const d = raw.trim();
    if (!d) continue;
    if (d.startsWith("-")) excludes.push(d.slice(1).trim());
    else includes.push(d);
  }
  return { includes, excludes };
}

// --- MCP client --------------------------------------------------------------

function sseEvents(text) {
  const payloads = [];
  let current = [];
  const flush = () => {
    if (current.length) payloads.push(current.join("\n"));
    current = [];
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) { flush(); continue; }
    if (line.startsWith(":")) continue;
    if (line.startsWith("data:")) { current.push(line.slice(5).trimStart()); continue; }
    if (line.startsWith("event:") || line.startsWith("id:") || line.startsWith("retry:")) continue;
    if (line.startsWith("{") || line.startsWith("[")) current.push(line);
  }
  flush();
  return payloads;
}

async function rpc(url, method, params, headers = {}, id = 1) {
  const body = { jsonrpc: "2.0", id, method };
  if (params !== undefined) body.params = params;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`MCP HTTP ${res.status} on ${method}`);
  const sessionId = res.headers.get("mcp-session-id") ?? undefined;
  const text = await res.text();
  for (const payload of sseEvents(text)) {
    try {
      const msg = JSON.parse(payload);
      if (msg && typeof msg === "object" && msg.id === id) return { msg, sessionId };
    } catch { /* keep looking */ }
  }
  throw new Error(`MCP ${method}: no JSON-RPC reply`);
}

async function exaSession(url) {
  const { msg: init, sessionId } = await rpc(url, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "multi-search", version: "1.0.0" },
  });
  if (init.error) throw new Error(`MCP initialize failed: ${init.error.message ?? JSON.stringify(init.error)}`);
  const negotiated = init.result?.protocolVersion ?? PROTOCOL_VERSION;
  if (!sessionId) throw new Error("MCP initialize returned no session id");
  await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "Mcp-Session-Id": sessionId,
      "MCP-Protocol-Version": negotiated,
    },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
  return {
    headers: { "Mcp-Session-Id": sessionId, "MCP-Protocol-Version": negotiated },
  };
}

async function mcpToolCall(url, sessionHeaders, toolName, args) {
  const { msg } = await rpc(url, "tools/call", { name: toolName, arguments: args }, sessionHeaders, 2);
  if (msg.error) throw new Error(`MCP tool ${toolName} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`);
  const content = msg.result?.content ?? [];
  return content.filter((c) => c && c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
}

// --- Exa search --------------------------------------------------------------

const TITLE_LINE = /^\s*Title:\s*(.*)$/;
const URL_LINE = /^\s*URL:\s*(.*)$/;
const HIGHLIGHTS_MARKER = /^\s*Highlights:/;

function parsePlainSearchText(text) {
  const results = [];
  let group = null;
  let inHighlights = false;
  const lines = text.split("\n");
  for (const [index, rawLine] of lines.entries()) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.trim().length === 0 || line.trim() === "---") {
      const next = lines[index + 1] ?? "";
      if (TITLE_LINE.test(next) || /^Searched \d+ sources\b/.test(next)) inHighlights = false;
      else if (inHighlights && group) group.highlights.push("");
      continue;
    }
    if (!inHighlights) {
      const title = TITLE_LINE.exec(line);
      if (title) {
        if (group && group.url) results.push(group);
        group = { title: title[1].trim(), url: undefined, highlights: [] };
        inHighlights = false;
        continue;
      }
      const url = URL_LINE.exec(line);
      if (url) {
        if (group?.url) { results.push(group); group = undefined; }
        group ??= { title: undefined, url: undefined, highlights: [] };
        group.url = url[1].trim();
        inHighlights = false;
        continue;
      }
      if (HIGHLIGHTS_MARKER.test(line)) {
        group ??= { title: undefined, url: undefined, highlights: [] };
        inHighlights = true;
        continue;
      }
      continue;
    }
    if (!group) continue;
    const highlight = line.trim();
    if (!highlight || highlight === "...") continue;
    group.highlights.push(highlight);
  }
  if (group) results.push(group);
  return results.filter((r) => r.url);
}

function parseAdvancedSearch(text) {
  try {
    const body = JSON.parse(text);
    if (!body || !Array.isArray(body.results)) return [];
    return body.results
      .filter((r) => r && typeof r === "object" && typeof r.url === "string")
      .map((r) => ({
        title: typeof r.title === "string" ? r.title : undefined,
        url: r.url,
        highlights: Array.isArray(r.highlights) ? r.highlights.filter((h) => typeof h === "string") : [],
        publishedDate: typeof r.publishedDate === "string" ? r.publishedDate : undefined,
      }));
  } catch {
    return [];
  }
}

async function searchWeb({ query, preset, domains, limit }) {
  const { includes, excludes } = stripExcludes(domains ?? (preset ? PRESETS[preset]?.domains : []) ?? []);
  const hasDomainFilter = includes.length > 0 || excludes.length > 0;
  const url = hasDomainFilter ? ADVANCED_URL : MCP_URL;
  const tool = hasDomainFilter ? "web_search_advanced_exa" : "web_search_exa";
  const args = hasDomainFilter
    ? { query, numResults: limit, includeDomains: includes, excludeDomains: excludes, enableHighlights: true, highlightsMaxCharacters: 300 }
    : { query, numResults: limit, objective: "high" };
  const session = await exaSession(url);
  const text = await mcpToolCall(url, session.headers, tool, args);
  return hasDomainFilter ? parseAdvancedSearch(text) : parsePlainSearchText(text);
}

// --- WeChat article fetch ----------------------------------------------------

function fetchWechatArticle(url) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [FETCH_WECHAT, url, "--no-images", "--json"], {
      stdio: ["ignore", "pipe", "ignore"],
      env: process.env,
    });
    let out = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.on("error", reject);
    child.on("close", () => {
      const start = out.indexOf("{");
      if (start === -1) return reject(new Error("微信抓取器无输出（检查 URL 是否为 mp.weixin.qq.com）"));
      try {
        const data = JSON.parse(out.slice(start));
        if (data && data.ok === false) return reject(new Error(data.error || "微信抓取失败"));
        resolve(data);
      } catch (err) {
        reject(new Error(`微信抓取器输出无法解析：${err.message}`));
      }
    });
  });
}

// --- output ------------------------------------------------------------------

function printResults(results, limit) {
  const shown = results.slice(0, limit);
  if (shown.length === 0) {
    console.log("（无结果）");
    return;
  }
  shown.forEach((r, i) => {
    console.log(`[${i + 1}] ${r.title ?? "（无标题）"}`);
    console.log(`    ${r.url}`);
    if (r.publishedDate) console.log(`    时间：${r.publishedDate}`);
    for (const h of (r.highlights ?? []).slice(0, 2)) {
      console.log(`    ${h.length > 200 ? `${h.slice(0, 200)}…` : h}`);
    }
  });
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch { return url; }
}

// --- commands ----------------------------------------------------------------

async function cmdSources() {
  console.log("可用信息源（presets / sources）：");
  for (const [name, preset] of Object.entries(PRESETS)) {
    if (name === "all") continue;
    console.log(`  ${name.padEnd(14)} ${preset.label}\n    域：${preset.domains.join(", ")}`);
  }
  console.log(`  all           全部（上述所有域）`);
  console.log(`\n专用子命令（非搜索 preset）：`);
  console.log(`  wechat        抓取微信公众号文章全文`);
  console.log(`\n社交媒体通道（X/Bluesky）请使用独立的 social-media-search 工具。`);
}

async function cmdSearch(argv) {
  const { flags, positional } = parseArgs(argv);
  const query = positional.join(" ").trim();
  if (!query) fail("用法：multi-search.mjs search <query> [--preset=NAME] [--domains=a,b] [--limit=N]");
  const limit = Number.parseInt(flags.get("limit") ?? "5", 10) || 5;
  const preset = flags.get("preset");
  if (preset && !PRESETS[preset]) fail(`未知 preset: ${preset}（用 sources 查看）`);
  const domains = flags.get("domains")?.split(",").map((s) => s.trim()).filter(Boolean);
  const label = preset ? PRESETS[preset].label : domains ? `自定义域（${domains.join(",")}）` : "全网搜索";
  console.log(`搜索：${query}（${label}）`);
  const results = await withRetry("搜索", () => searchWeb({ query, preset, domains, limit }));
  console.log(`共 ${results.length} 条结果：`);
  printResults(results, limit);
}

async function cmdMulti(argv) {
  const { flags, positional } = parseArgs(argv);
  const query = positional.join(" ").trim();
  if (!query) fail("用法：multi-search.mjs multi <query> [--sources=a,b] [--limit=N]");
  const limit = Number.parseInt(flags.get("limit") ?? "4", 10) || 4;
  const sources = (flags.get("sources")?.split(",").map((s) => s.trim()).filter(Boolean)) ?? ["google", "bing", "huggingface", "github", "weixin"];
  for (const source of sources) {
    if (!PRESETS[source] || source === "all") fail(`未知信息源: ${source}（用 sources 查看）`);
  }
  console.log(`多信息源检索：${query}（${sources.join(", ")}）`);
  for (const source of sources) {
    const preset = PRESETS[source];
    console.log(`\n===== ${preset.label}（${source}）=====`);
    try {
      const results = await withRetry("搜索", () => searchWeb({ query, domains: preset.domains, limit }));
      printResults(results, limit);
    } catch (err) {
      console.log(`（检索失败：${err.message}）`);
    }
  }
}

async function cmdWechat(argv) {
  const { flags, positional } = parseArgs(argv);
  const url = positional[0];
  if (!url) fail("用法：multi-search.mjs wechat <mp.weixin.qq.com URL> [--json] [--full]");
  if (!/^https?:\/\/([^/]*\.)?weixin\.qq\.com\//.test(url)) fail("URL 必须是微信公众号文章链接（mp.weixin.qq.com）");
  const data = await fetchWechatArticle(url);
  if (flags.has("json")) {
    console.log(JSON.stringify(data, null, 2));
    return;
  }
  const account = data.account?.nickname ?? "未知";
  console.log(`标题：${data.title ?? "（无标题）"}`);
  console.log(`公众号：${account}${data.author ? `  作者：${data.author}` : ""}${data.publish_time?.display ? `  时间：${data.publish_time.display}` : ""}`);
  if (data.digest) console.log(`摘要：${data.digest}`);
  console.log(`链接：${data.url ?? url}`);
  const content = data.content_text ?? "";
  const full = flags.has("full");
  console.log("\n正文：");
  console.log(full ? content : content.slice(0, 1800) + (content.length > 1800 ? `\n…（共 ${content.length} 字，加 --full 查看全文）` : ""));
  const images = Array.isArray(data.images) ? data.images.length : 0;
  const links = Array.isArray(data.links) ? data.links.length : 0;
  const blocks = Array.isArray(data.content_blocks) ? data.content_blocks.length : 0;
  console.log(`\n[${blocks} 个正文块 · ${images} 张图 · ${links} 个链接${data.comments?.items?.length ? ` · ${data.comments.items.length} 条评论` : ""}]`);
}

// --- entry -------------------------------------------------------------------

const [command, ...rest] = process.argv.slice(2);
try {
  switch (command) {
    case "sources":
      await cmdSources();
      break;
    case "search":
      await cmdSearch(rest);
      break;
    case "multi":
      await cmdMulti(rest);
      break;
    case "wechat":
      await cmdWechat(rest);
      break;
    default:
      console.log("用法：");
      console.log("  multi-search.mjs sources");
      console.log("  multi-search.mjs search <query> [--preset=NAME] [--domains=a,b] [--limit=N]");
      console.log("  multi-search.mjs multi <query> [--sources=a,b] [--limit=N]");
      console.log("  multi-search.mjs wechat <mp.weixin.qq.com URL> [--json] [--full]");
      console.log("\n（X/Bluesky 社交媒体通道已拆分到 social-media-search 工具）");
      process.exit(command ? 1 : 0);
  }
} catch (err) {
  console.error(`\n错误：${err.message}`);
  process.exit(1);
}
