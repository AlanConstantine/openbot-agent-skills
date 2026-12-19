---
name: social-media-search
description: 社交媒体内容检索（独立工具，失效风险与主检索隔离）：X/Twitter 单条推文全文与用户资料、Bluesky
  帖子搜索、X 公开帖子链接发现（fxtwitter/vxtwitter 匿名 API + 官方 Bluesky API + Exa）。当用户要读某条推文、查
  X 用户资料、搜 Bluesky 讨论或在 X 上发现内容链接时使用。常规网页/公众号检索用 multi-source-search，不用本 skill。
---

# Social Media Search（社交媒体检索）

独立封装的社交媒体通道。这些接口是第三方匿名 API，**失效风险高**，因此与
`multi-source-search`（常规多源检索）分离：一个通道挂了不污染主工具，反之亦然。

零依赖 CLI：`scripts/social-search.mjs`（Node ≥ 18）。直连失败时自动降级 curl 直连/本地代理 `http://127.0.0.1:7897`，无需手动配置。

## 检索步骤

1. 看通道与平台边界：`node scripts/social-search.mjs sources`。
2. X/Twitter 单条推文全文或用户资料（链接、用户名、user/status/id、纯推文 ID 均可）：
   ```bash
   node scripts/social-search.mjs tweet "<推文 URL | 用户名 | user/status/id | 推文ID>" [--json]
   ```
   CLI 已内置全部实测坑的容错：路径自动转 `/<user>/status/<id>`（URL 形式直接传会 404）、content-type 校验（防"200 + HTML 错误页"）、重定向出站检测（防 302 到 GitHub 的假成功）、vxTwitter 兜底与自动重试。
3. Bluesky 搜索（官方公共 API，免 key）：
   ```bash
   node scripts/social-search.mjs bsky "<query>" --limit=5
   ```
   注意端点是 `api.bsky.app`；`public.api.bsky.app` 在本网络环境被 CDN 挡 403，勿用。
4. X 链接发现（先发现链接、再用 tweet 取全文的闭环第一步）：
   ```bash
   node scripts/social-search.mjs xfind "<query>" --limit=5
   ```
   走 Exa 官方 MCP 的 `web_search_exa`（2026-12 起 v3.7.0 废弃了旧的 `web_search_advanced_exa`，旧工具会静默返回空结果）。
   **覆盖不稳定**：0 条不代表没有；x.com 直链常被镜像站（bird.makeup 等）和报道页替代，
   CLI 会自动从结果提取「发现推文 ID」，直接喂给 tweet 即可闭环。

## 何时使用

- 用户给出 X/Twitter 推文链接要求读全文或看互动数
- 用户要查某个 X 用户的资料（粉丝/简介/注册时间）
- 用户要搜 Bluesky 上的讨论
- 用户想在 X 上找某个话题的内容（先 xfind 发现链接，再 tweet 取全文）

## 边界（如实告知用户，不要假装能搜）

- X **没有免费搜索 API**：xfind 只能碰运气式覆盖被 Exa 索引的帖子；官方 API 读取按量计费。
- Facebook/Instagram/小红书/微博：无免费公开检索接口，直接说明限制。
- 全部通道匿名免 key；公共接口，调用频率请适度。