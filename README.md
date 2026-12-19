# OpenBot Agent Skills

一组给本地 AI 助理（OpenBot / pi 等宿主）使用的中文技能（Agent Skills）。每个技能是一个自带 `SKILL.md` 的文件夹，宿主 agent 按任务的匹配度自动加载，也可以用 `bash` 直接调用内置脚本。

检索类技能零依赖公开接口，**无需 API key**；`smart-imagegen` 复用 Pi 已配置的 `generate_image` 模型，不额外引入 API key。

## 技能列表

| 技能 | 用途 | 依赖 |
|---|---|---|
| [multi-source-search](multi-source-search/) | 跨信息源检索与抓取：Google、Bing、Hugging Face、GitHub、PyPI、npm、微信公众号（含公众号**全文**抓取） | Node ≥ 18 |
| [social-media-search](social-media-search/) | 社交媒体检索（独立封装，失效风险与主检索隔离）：X/Twitter 单条推文全文与用户资料、Bluesky 搜索、X 帖子链接发现 | Node ≥ 18 |
| [smart-imagegen](smart-imagegen/) | 成本感知文生图路由与提示词准备：按任务在 6 个已接入的 Qwen-Image / GPT-Image 模型间选择，并复用 garden-skills 模板与 Qwen-Image-2.1 规范 | Pi `generate_image` 扩展；路由脚本仅需 Python 3 标准库 |

## 设计原则

- **失效风险隔离**：依赖第三方匿名接口的通道（如 fxtwitter/Exa）单独成技能，一个挂了不污染其他能力。
- **实测纪律**：所有第三方端点都经过真实请求验证（HTTP 状态、content-type、假成功防护），并把踩过的坑写进 `SKILL.md`。
- **零配置优先**：检索类技能免 key、免注册，命令行工具零 npm 依赖，Node ≥ 18 直接跑；文生图技能复用 Pi 既有模型配置。

## 使用方式

- **OpenBot**：把技能文件夹登记为本地 skill 并安装给助理，agent 会按 `SKILL.md` 的 description 自动触发。
- **pi / 其他 CLI agent**：放进 agent 的 skills 目录（如 `~/.pi/agent/skills/`），或在对话里指名让 agent 运行 `scripts/` 下的脚本。
- **手动调用**：各技能脚本都是独立 CLI，见各自 `SKILL.md` 的用法示例。

## 已知边界（如实声明）

- X 没有免费搜索 API：`social-media-search` 的链接发现依赖搜索引擎间接索引，覆盖不稳定。
- 微信公众号正文抓取为匿名访问：拿不到读数/点赞/评论（平台限制）。
- 搜索类技能返回标题+URL+摘要，不是整页正文；整页渲染需要宿主浏览器。
- `smart-imagegen` 只负责路由与提示词准备，实际出图依赖 Pi 宿主的 `generate_image` 工具；当前不支持参考图改图、蒙版、seed、透明背景、SVG 或 GIF。

## 许可

各技能文件夹内代码为 MIT（见各目录说明）；`multi-source-search/scripts/fetch_wechat_article.cjs` 源自 [dsh-wechat-article-fetcher](https://www.npmjs.com/package/dsh-wechat-article-fetcher)（MIT，许可证随附）。`smart-imagegen` 内嵌的 `gpt-image-2` 模板来自 ConardLi/garden-skills（MIT），`qwen-image-2-1-prompter` 规则来自 iamyoki/qwen-image-2.1-skill（Apache-2.0），来源与许可证随附。

仓库整体：[MIT](LICENSE)。
