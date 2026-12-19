# Routing and budget policy

The wiring facts come from the local Pi `generate_image` extension and model
registry (`~/.pi/agent/extensions/imagegen.ts`, `~/.pi/agent/models.json`),
checked on 2026-12-19. Re-check your local whitelist if your Pi setup differs.

| Provider | Wired model | Position | Typical trigger |
|---|---|---|---|
| aliyun-qwen | `qwen-image-3.0` | economy default | general photos, illustrations, scenes |
| aliyun-qwen | `qwen-image-3.0-pro` | quality escalation | explicit final/print/fine-material request |
| aliyun-qwen | `qwen-image-2.1-pro` | specialist | explicit Qwen-Image-2.1 prompt/compat request |
| tokenhub | `og-image-2-standard` | economy GPT route | poster, UI, infographic, labels, typography |
| tokenhub | `og-image-2-5-flare-standard` | fast GPT route | quick drafts or budget visual exploration |
| tokenhub | `og-image-2-5-sunburst-standard` | quality GPT route | final/dense-detail typography or layout |

## Selection order

1. Honor an explicitly requested wired model.
2. Honor an explicit Qwen-Image-2.1 prompt/format requirement.
3. Detect text/layout work: poster, cover, UI, infographic, diagram, labels, typography.
4. For text/layout work, choose `og-image-2-standard` unless the brief explicitly asks for a quick draft (`flare`) or final/dense detail (`sunburst`).
5. For other images, choose `qwen-image-3.0` unless the brief explicitly asks for final/print/detail quality (`qwen-image-3.0-pro`).

## Budget guardrails

- No model call for prompt-only requests, SVG/code-native diagrams, or critique.
- One call per asset; no unsolicited multi-model comparisons or extra sizes.
- Use 1024x1024 unless the asset shape requires landscape (1536x1024) or portrait (1024x1536).
- Do not automatically retry or upgrade. If an essential element fails, make at most one targeted retry; explain before paying for an upgraded tier.
- These are routing rules, not a claim that a pricier model always wins. No local price table or universal quality benchmark was supplied.

## Prompt layers

- `general-imagegen`: `references/prompting-checklist.md`
- `garden-gpt-image-2`: vendored prompt templates from ConardLi/garden-skills; Mode B host-native only.
- `qwen-image-2.1-prompter`: vendored observer-style rules from iamyoki/qwen-image-2.1-skill.

`generate_image` currently has no reference-image/edit/mask parameter. Do not route editing requests to a text-to-image call and pretend they succeeded.
