---
name: multi-source-search
description: 跨多个信息源检索与抓取：Google、Bing、Hugging Face、GitHub、PyPI、npm、微信公众号（keyless
  Exa 搜索 + 公众号正文抓取）。当用户要跨站检索或查公众号全文时使用。X/Bluesky 等社交媒体请用 social-media-search skill。
---

# Multi-source Search（多信息源检索）

零依赖 CLI：`scripts/multi-search.mjs`（Node ≥ 18），pi / OpenBot 等任意宿主可直接调用的纯 Node 程序；覆盖搜索引擎与公众号。X/Bluesky 等社交媒体通道已拆分到独立的 `social-media-search` skill（失效风险隔离，不混在本工具里）。

## 检索步骤

1. 先列可用信息源：`node scripts/multi-search.mjs sources`——preset 名写错会被当成自定义域而空跑一轮。
2. 单源检索：
   ```bash
   node scripts/multi-search.mjs search "<query>" --preset=github
   node scripts/multi-search.mjs search "<query>" --domains=huggingface.co,github.com --limit=5
   ```
   带 `--preset`/`--domains` 走高级搜索（带 highlight），失败自动重试一次。
3. 多源检索：`node scripts/multi-search.mjs multi "<query>" --sources=google,huggingface,github,weixin`（默认 `google,bing,huggingface,github,weixin`）。按源分段输出、单源失败不中断其余源，所以某段报错只补该源，不要整体重跑。
4. 公众号全文：`node scripts/multi-search.mjs wechat "https://mp.weixin.qq.com/s/xxxx" [--full]`。搜索结果只给被索引的片段，正文必须走此子命令；平台不返回读数/点赞/评论。
5. 命中不足时先重试、再放宽 `--limit` 或换 preset；整页动态渲染才降级到宿主浏览器兜底。

## 新增第三方通道的实测纪律（适用于本 skill 和社交通道）

1. 用 `curl -x http://127.0.0.1:7897 --max-time 15 <端点>` 打真实请求，同时看 HTTP 状态、响应体和 `content-type`，不要凭文档假设可用。
2. 警惕“假成功”：HTTP 200 + HTML 错误页、或 302 重定向到第三方站点对 `Accept: application/json` 返回 200 JSON；解析前必须校验 content-type 和最终 URL 域名。
3. 失效风险高的通道单独封装成独立工具（如 social-media-search），不混入主检索工具，以免一个通道失效污染其余能力。
4. Mastodon 各实例策略差异大（有的公共时间线要求登录、有的实例连不通），暂不纳入。
5. 封装时把端点选择、路径格式、校验和兜底顺序写进实现，错误要显式抛出而不是静默返回空结果。

## 何时使用

- 用户要求跨多个站点检索（如「Google + HuggingFace + GitHub 一起搜」「公众号里有没有关于 X 的文章」）
- 用户给出 `mp.weixin.qq.com` 链接并要求读取内容
- 需要对比不同信息源的结果
- （X/Bluesky 等社交媒体内容 → 用 social-media-search skill）

## 输出与验收

- `search`/`multi` 返回标题+URL+摘要片段，**不是整页正文**；正文用公众号子命令或宿主浏览器取。
- 按信息源分段给出结果，标明每源命中数、失败原因，并说明结构性盲区（登录墙、付费墙、数小时内的新内容、部分中文社区索引不全）。
- 自查：每条结论都能落到一个可点开的 URL；用到的通道都实测过 HTTP 状态与响应格式；单源失败已单独重试或明确交代，不污染其余源的结论。
- 无需 API key，依赖公开接口，控制调用频率；代码/源码搜索不在本工具范围内。
