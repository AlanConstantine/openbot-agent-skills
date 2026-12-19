#!/usr/bin/env node
/**
 * social-search — 独立的社交媒体检索 CLI（X/Twitter + Bluesky）。
 *
 * 与 multi-source-search 分离：社交媒体通道依赖第三方匿名接口（fxtwitter/
 * vxTwitter/Bluesky 公共 API/Exa 间接索引），失效风险高，单独封装以免污染
 * 主检索工具。零依赖（Node >= 18）。
 *
 * 用法：
 *   social-search.mjs sources
 *   social-search.mjs tweet <X/Twitter URL | 用户名 | user/status/id | 推文ID> [--json]
 *   social-search.mjs bsky <query> [--limit=N] [--json]
 *   social-search.mjs xfind <query> [--limit=N] [--json]
 *
 * 通道说明（2026-12 实测）：
 *   tweet  fxtwitter 匿名 API 取单条推文/用户资料，vxTwitter 自动兜底；不能搜索
 *   bsky   官方 api.bsky.app 公共搜索（public.api.bsky.app 本机被 CDN 挡 403）
 *   xfind  Exa 间接搜 X 公开帖子，覆盖不稳定，仅用于发现推文链接/ID，再用 tweet
 *          取全文。2026-12 适配 Exa MCP v3.7.0：web_search_advanced_exa 已废弃
 *          （返回空状态 JSON），改用 web_search_exa（需 objective 参数，返回
 *          Title/URL/Published/Highlights 纯文本），并从镜像站结果提取推文 ID。
 *
 * 网络容错：先直连；网络级失败（DNS/TUN/CDN 挡出口 IP 等）时依次降级到
 * curl 直连、curl 走本地代理 http://127.0.0.1:7897。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const API_TIMEOUT_MS = 20_000;
const LOCAL_PROXY = "http://127.0.0.1:7897";
const UA = "social-search/1.0";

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

/**
 * GET a URL and require a JSON response.
 * 已实测的两个坑，必须防住：
 *  1) fxtwitter 对不存在的推文返回 HTTP 200 + HTML 错误页 → 校验 content-type；
 *  2) 无效用户名被 302 重定向到 github.com（对 Accept: json 返回 200 JSON）
 *     → 校验最终 URL 仍在预期域名。
 * 直连失败（网络层）时降级：curl 直连 → curl 本地代理。
 */
async function getJSON(url, expectedHost) {
  const check = async (raw) => {
    const { body, contentType, finalUrl, status } = raw;
    if (!contentType.includes("json")) {
      throw new Error(`非 JSON 响应（HTTP ${status}，content-type=${contentType || "未知"}），目标可能不存在`);
    }
    if (expectedHost) {
      let finalHost;
      try { finalHost = new URL(finalUrl).hostname; } catch { finalHost = null; }
      if (finalHost !== expectedHost) {
        throw new Error(`响应被重定向到 ${finalUrl}，目标可能不存在`);
      }
    }
    const data = JSON.parse(body);
    if (status >= 400) throw new Error(`HTTP ${status}：${body.slice(0, 200)}`);
    return data;
  };
  // 1) 直连（多数情况下最快）
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
      redirect: "follow",
    });
    return await check({
      body: await res.text(),
      contentType: res.headers.get("content-type") ?? "",
      finalUrl: res.url,
      status: res.status,
    });
  } catch (err) {
    const networkLevel = err instanceof TypeError || /fetch failed|terminated|timeout/i.test(err.message ?? "");
    if (!networkLevel) throw err;
  }
  // 2) curl 直连 → 3) curl 本地代理
  for (const proxy of [null, LOCAL_PROXY]) {
    const args = ["-s", "-L", "--max-time", "20", "-A", UA, "-H", "Accept: application/json",
      "-w", "\n__META__%{http_code}|%{content_type}|%{url_effective}"];
    if (proxy) args.push("-x", proxy);
    args.push(url);
    try {
      const { stdout } = await execFileAsync("curl", args);
      const cut = stdout.lastIndexOf("\n__META__");
      if (cut === -1) throw new Error("curl 输出无元信息");
      const body = stdout.slice(0, cut);
      const [status, contentType, finalUrl] = stdout.slice(cut + 9).split("|");
      return await check({ body, contentType: contentType ?? "", finalUrl, status: Number(status) });
    } catch (err) {
      if (err.code === undefined || err.stdout === undefined) throw new Error(`网络请求失败（直连与代理均不通）：${err.message}`);
    }
  }
  throw new Error("目标不可达：直连与本地代理均失败");
}

// --- tweet（X/Twitter） -------------------------------------------------------

/**
 * 解析目标为 { user, id? }。接受完整 URL（x.com/twitter.com/fxtwitter/nitter 等）、
 * user/status/id、user/id、裸用户名。
 * 注意：fxtwitter 的 API 路径必须是 /user/status/id —— URL 形式 /x.com/user/id 会 404（实测）。
 */
function parseTweetTarget(input) {
  let rest = input.trim();
  if (/^https?:\/\//i.test(rest)) {
    const u = new URL(rest);
    rest = u.pathname.replace(/^\/+/, "");
  }
  const parts = rest.split("/").filter(Boolean);
  if (parts.length >= 3 && parts[1] === "status") return { user: parts[0], id: parts[2] };
  if (parts.length >= 2) return { user: parts[0], id: parts[1] };
  if (parts.length === 1 && /^\d{5,25}$/.test(parts[0])) return { user: "i", id: parts[0] }; // 纯推文 ID：fxtwitter 接受 /i/status/id 占位用户名
  if (parts.length === 1 && !/^\d+$/.test(parts[0])) return { user: parts[0] };
  return null;
}

function normalizeTweet(data, host) {
  if (host.includes("fxtwitter") && data.tweet) {
    const t = data.tweet;
    return {
      source: host,
      author: t.author?.name,
      handle: t.author?.screen_name ? `@${t.author.screen_name}` : undefined,
      text: t.text,
      date: t.created_at,
      likes: t.likes, retweets: t.retweets, replies: t.replies, views: t.views,
      media: (t.media?.photos ?? []).map((p) => p.url).concat((t.media?.videos ?? []).map((v) => v.url)),
      url: t.url,
      quoteUrl: t.quote?.url,
    };
  }
  // vxTwitter 扁平格式（字段名不同，分别映射）
  return {
    source: host,
    author: data.user_name,
    handle: data.user_screen_name ? `@${data.user_screen_name}` : undefined,
    text: data.text,
    date: data.date,
    likes: data.likes, retweets: data.retweets, replies: data.replies, views: undefined,
    media: (data.media_extended ?? []).map((m) => m.url),
    url: data.tweetURL,
  };
}

/** Normalize a vxTwitter flat profile（fxtwitter 用户资料端点不可靠，vxTwitter 更稳） */
function normalizeProfile(data, host) {
  return {
    source: host,
    name: data.name,
    screen_name: data.screen_name ? `@${data.screen_name}` : undefined,
    description: data.description,
    location: data.location,
    followers: data.followers_count,
    following: data.following_count,
    tweets: data.tweet_count,
    joined: data.created_at,
  };
}

/** 取单条推文或用户资料：fxtwitter 优先，vxTwitter 兜底，各端点两次尝试。 */
async function fetchTweet(user, id) {
  const endpoints = id
    ? [{ url: `https://api.fxtwitter.com/${encodeURIComponent(user)}/status/${encodeURIComponent(id)}`, ok: (d) => d.tweet != null },
       { url: `https://api.vxtwitter.com/${encodeURIComponent(user)}/status/${encodeURIComponent(id)}`, ok: (d) => typeof d.text === "string" }]
    : [{ url: `https://api.fxtwitter.com/${encodeURIComponent(user)}`, ok: (d) => d.user != null },
       { url: `https://api.vxtwitter.com/${encodeURIComponent(user)}`, ok: (d) => d.name != null }];
  let lastErr;
  for (const { url, ok } of endpoints) {
    const host = new URL(url).host;
    for (const attempt of [1, 2]) {
      try {
        const data = await getJSON(url, host);
        if (!ok(data)) throw new Error("响应结构不符合预期，目标可能不存在");
        return { data, host };
      } catch (err) {
        lastErr = err;
        await sleep(1200);
      }
    }
  }
  throw lastErr;
}

async function cmdTweet(argv) {
  const { flags, positional } = parseArgs(argv);
  const target = parseTweetTarget(positional.join(" "));
  if (!target?.user) fail("用法：social-search.mjs tweet <X/Twitter 链接 | 用户名 | user/status/id> [--json]");
  const { data, host } = await fetchTweet(target.user, target.id);
  if (target.id) {
    const t = normalizeTweet(data, host);
    if (flags.has("json")) { console.log(JSON.stringify(t, null, 2)); return; }
    console.log(`来源：${t.source}`);
    console.log(`作者：${t.author ?? "未知"}${t.handle ? `（${t.handle}）` : ""}${t.date ? `  时间：${t.date}` : ""}`);
    console.log(`链接：${t.url ?? "（无）"}`);
    console.log("\n正文：");
    console.log(t.text || "（空）");
    const stats = [t.likes != null && `赞 ${t.likes}`, t.retweets != null && `转推 ${t.retweets}`,
      t.replies != null && `回复 ${t.replies}`, t.views != null && `阅读 ${t.views}`].filter(Boolean);
    if (stats.length) console.log(`\n[${stats.join(" · ")}]`);
    if (t.media?.length) console.log(`媒体：\n  ${t.media.join("\n  ")}`);
    if (t.quoteUrl) console.log(`引用推文：${t.quoteUrl}`);
    return;
  }
  // 用户资料（vxTwitter 兜底路径更稳）
  let u = data.user ?? data;
  if (host.includes("vxtwitter")) u = normalizeProfile(data, host);
  if (flags.has("json")) { console.log(JSON.stringify(u, null, 2)); return; }
  if (u.source) console.log(`来源：${u.source}`);
  console.log(`用户：${u.name ?? "未知"}${u.screen_name ? `（${u.screen_name}）` : ""}${u.joined ? `  注册：${u.joined}` : ""}`);
  console.log(`简介：${u.description ?? "（无）"}`);
  if (u.location) console.log(`位置：${u.location}`);
  const stats = [u.followers != null && `粉丝 ${u.followers}`, u.following != null && `关注 ${u.following}`,
    u.tweets != null && `推文 ${u.tweets}`].filter(Boolean);
  if (stats.length) console.log(stats.join(" · "));
  if (u.website?.url) console.log(`网站：${u.website.url}`);
}

// --- bsky（Bluesky） ----------------------------------------------------------

/** 官方 api.bsky.app（public.api.bsky.app 本机被 CDN 挡 403，勿用）。 */
async function bskySearch(query, limit) {
  const url = `https://api.bsky.app/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(query)}&limit=${Math.min(limit, 50)}`;
  const data = await getJSON(url, "api.bsky.app");
  return (data.posts ?? []).map((p) => ({
    author: p.author?.displayName,
    handle: p.author?.handle,
    text: p.record?.text,
    date: p.record?.createdAt,
    likes: p.likeCount ?? 0,
    reposts: p.repostCount ?? 0,
    replies: p.replyCount ?? 0,
    url: p.uri ? `https://bsky.app/profile/${p.author?.handle}/post/${p.uri.split("/").pop()}` : undefined,
  }));
}

async function cmdBsky(argv) {
  const { flags, positional } = parseArgs(argv);
  const query = positional.join(" ").trim();
  if (!query) fail("用法：social-search.mjs bsky <query> [--limit=N] [--json]");
  const limit = Number.parseInt(flags.get("limit") ?? "5", 10) || 5;
  const posts = await withRetry("Bluesky 搜索", () => bskySearch(query, limit));
  if (flags.has("json")) { console.log(JSON.stringify(posts, null, 2)); return; }
  console.log(`Bluesky 搜索：${query}（共 ${posts.length} 条）`);
  if (posts.length === 0) { console.log("（无结果）"); return; }
  posts.slice(0, limit).forEach((p, i) => {
    console.log(`\n[${i + 1}] ${p.author ?? "未知"}${p.handle ? `（@${p.handle}）` : ""}${p.date ? `  ${p.date}` : ""}`);
    console.log(`    ${(p.text ?? "").slice(0, 400)}`);
    if (p.url) console.log(`    ${p.url}`);
    console.log(`    [赞 ${p.likes} · 转发 ${p.reposts} · 回复 ${p.replies}]`);
  });
}

// --- xfind（Exa 间接搜 X，发现推文链接用） --------------------------------------

const MCP_URL = "https://mcp.exa.ai/mcp?tools=web_search_exa";
const PROTOCOL_VERSION = "2024-11-05";

function sseEvents(text) {
  const payloads = [];
  let current = [];
  const flush = () => { if (current.length) payloads.push(current.join("\n")); current = []; };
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

async function mcpRpc(url, method, params, headers = {}, id = 1) {
  const body = { jsonrpc: "2.0", id, method };
  if (params !== undefined) body.params = params;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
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

function parseSearchText(text) {
  const results = [];
  for (const block of text.split(/\n\s*---\s*\n/)) {
    const field = (label) => {
      const m = block.match(new RegExp(`^${label}:\\s*(.*)$`, "m"));
      return m && m[1].trim() && m[1].trim() !== "N/A" ? m[1].trim() : undefined;
    };
    const url = field("URL");
    if (!url || !/^https?:\/\//.test(url)) continue;
    const hi = block.match(/^Highlights:\s*\n([\s\S]*)$/m);
    results.push({
      title: field("Title"),
      url,
      publishedDate: field("Published"),
      author: field("Author"),
      highlights: hi && hi[1].trim() ? [hi[1].trim()] : [],
    });
  }
  return results;
}

/** 从结果文本提取推文 ID（x.com 状态链接、/i/web/status、bird.makeup 等镜像格式）。 */
function extractTweetIds(texts) {
  const ids = new Set();
  const joined = texts.join("\n");
  const patterns = [
    /(?:x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|fixupx\.com)\/[A-Za-z0-9_]+\/status(?:es)?\/(\d{5,25})/g,
    /(?:x\.com|twitter\.com)\/i\/(?:web\/)?status(?:es)?\/(\d{5,25})/g,
    /bird\.makeup\/@?[A-Za-z0-9_]+\/(\d{5,25})/g,
  ];
  for (const re of patterns) for (const m of joined.matchAll(re)) ids.add(m[1]);
  return [...ids];
}

/** Exa 搜索 X 被索引的公开帖子。覆盖不稳定，只用于发现链接。 */
async function xFind(query, limit) {
  const { msg: init, sessionId } = await mcpRpc(MCP_URL, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "social-search", version: "1.1.0" },
  });
  if (init.error) throw new Error(`MCP initialize failed: ${init.error.message ?? JSON.stringify(init.error)}`);
  const negotiated = init.result?.protocolVersion ?? PROTOCOL_VERSION;
  const headers = { "Mcp-Session-Id": sessionId, "MCP-Protocol-Version": negotiated };
  const { msg } = await mcpRpc(MCP_URL, "tools/call", {
    name: "web_search_exa",
    arguments: {
      query,
      numResults: limit,
      objective: "Prioritize X/Twitter posts about the topic, including direct x.com or twitter.com status URLs and mirrors of X posts (bird.makeup, nitter, analytics sites). Extract any tweet IDs or status URLs found.",
    },
  }, headers, 2);
  if (msg.error) throw new Error(`MCP tool failed: ${msg.error.message ?? JSON.stringify(msg.error)}`);
  const text = (msg.result?.content ?? []).filter((c) => c?.type === "text").map((c) => c.text).join("\n");
  return parseSearchText(text);
}

async function cmdXfind(argv) {
  const { flags, positional } = parseArgs(argv);
  const query = positional.join(" ").trim();
  if (!query) fail("用法：social-search.mjs xfind <query> [--limit=N] [--json]（发现推文链接，全文用 tweet 取）");
  const limit = Number.parseInt(flags.get("limit") ?? "5", 10) || 5;
  const results = await withRetry("X 链接发现", () => xFind(query, limit));
  if (flags.has("json")) { console.log(JSON.stringify(results, null, 2)); return; }
  console.log(`X 公开帖子链接发现（Exa 索引，覆盖有限）：${query}（共 ${results.length} 条）`);
  if (results.length === 0) { console.log("（无结果：不代表 X 上没有，只是未被索引覆盖。拿到具体链接后可用 tweet 取全文。）"); return; }
  results.slice(0, limit).forEach((r, i) => {
    console.log(`\n[${i + 1}] ${r.title ?? "（无标题）"}`);
    console.log(`    ${r.url}`);
    if (r.publishedDate) console.log(`    时间：${r.publishedDate}`);
    for (const h of (r.highlights ?? []).slice(0, 2)) console.log(`    ${h.length > 300 ? `${h.slice(0, 300)}…` : h}`);
  });
  const ids = extractTweetIds(results.flatMap((r) => [r.url ?? "", r.title ?? "", ...(r.highlights ?? [])]));
  console.log("\n提示：取某条推文全文用 `social-search.mjs tweet <链接 | 推文ID>`。");
  if (ids.length) console.log(`发现推文 ID：${ids.join("、")}（例如 \`social-search.mjs tweet ${ids[0]}\`）`);
}

// --- sources / entry ----------------------------------------------------------

function cmdSources() {
  console.log("社交媒体检索通道（独立工具，与 multi-source-search 分离）：");
  console.log(`  tweet       X/Twitter 单条推文全文或用户资料（fxtwitter 匿名 API，vxTwitter 兜底）。不能搜索。`);
  console.log(`  bsky        Bluesky 帖子搜索（官方 api.bsky.app 公共 API，免 key）。`);
  console.log(`  xfind       Exa 间接发现 X 公开帖子链接（覆盖不稳定，仅用于导航；全文用 tweet）。`);
  console.log(`\n无免费搜索 API 的平台：X 全量搜索、Facebook（Graph API 需认证且限自己主页）、Instagram、小红书、微博。`);
}

const [command, ...rest] = process.argv.slice(2);
try {
  switch (command) {
    case "sources": cmdSources(); break;
    case "tweet": await cmdTweet(rest); break;
    case "bsky": await cmdBsky(rest); break;
    case "xfind": await cmdXfind(rest); break;
    default:
      console.log("用法：");
      console.log("  social-search.mjs sources");
      console.log("  social-search.mjs tweet <X/Twitter 链接 | 用户名 | user/status/id | 推文ID> [--json]");
      console.log("  social-search.mjs bsky <query> [--limit=N] [--json]");
      console.log("  social-search.mjs xfind <query> [--limit=N] [--json]");
      process.exit(command ? 1 : 0);
  }
} catch (err) {
  console.error(`\n错误：${err.message}`);
  process.exit(1);
}