---
name: smart-imagegen
description: Cost-aware text-to-image router for Pi. Use for any new raster image request when you want the best economical result across the configured Qwen-Image and GPT-Image (og-image) models. Routes general images to qwen-image-3.0, quality finals to qwen-image-3.0-pro, explicit Qwen-Image-2.1 tasks to qwen-image-2.1-pro, text-heavy posters/UI/infographics to og-image-2-standard, fast GPT drafts to og-image-2-5-flare-standard, and dense detail to og-image-2-5-sunburst-standard. Uses ConardLi garden-skills gpt-image-2 templates for layout-heavy briefs and calls Pi generate_image.
---

# smart-imagegen

Cost-aware text-to-image routing and prompt preparation for Pi. The actual image call always uses Pi's `generate_image` tool. This skill only selects the route, prepares the prompt, and defines the economy rules.

## Non-negotiables

- Use `generate_image` for execution. Do not run the vendored upstream scripts and do not ask for a second API key.
- The six wired models are the only valid targets. Never silently substitute another model after an error.
- One brief normally means one paid image call. Do not generate multiple variants in parallel or retry speculatively.
- Never call an image model when the user only wants a prompt, critique, a code-native diagram, or an SVG.

## Workflow

1. **Route first.** Run the deterministic router from this skill directory:

   ```bash
   python3 scripts/route.py --brief "<complete brief>" --aspect <square|landscape|portrait> [--priority economy|fast|quality] [--requested-model MODEL_ID] [--log output/route-log.jsonl] [--test-id ID]
   ```

   Read its JSON. Use `route.provider`, `route.model`, `route.size`, and `route.prompt_layer` exactly.

2. **Prepare the prompt for the selected layer.**
   - `general-imagegen`: follow `references/prompting-checklist.md`; turn the brief into a compact production prompt without inventing unrelated objects.
   - `garden-gpt-image-2`: read only the nearest `template_hint` file under `references/vendor/gpt-image-2/` (or the closest matching file there). Work in the upstream skill's **Mode B host-native** mode: use its structure and constraints as prompt guidance, then call Pi's `generate_image`. Never invoke its scripts or request `OPENAI_API_KEY`. Quote all in-image text verbatim.
   - `qwen-image-2.1-prompter`: read `references/vendor/qwen-image-2-1-prompter/references/t2i_rules.md` and follow the observer-style rewrite rules. The router's `size` supplies the aspect ratio; do not also write pixels into the prompt.

3. **Execute once.** Call `generate_image` with the routed provider and model, the requested size, and a descriptive filename. Put project assets in the project's asset directory; otherwise use `output/imagegen`.

4. **Validate and report.** Check that the file exists and opens, and check it against the brief (subject, text, layout, constraints). Report the model actually used, provider, size, saved path, and any mismatch. If a required element fails, make at most one targeted retry or explain why the next tier is justified before spending more.

## Routing table

| Brief type | Default model | Escape hatch |
|---|---|---|
| General photo, illustration, scene, mood | `qwen-image-3.0` | `qwen-image-3.0-pro` only for an explicit final/print/detail priority |
| Explicit Qwen-Image-2.1 prompt or 2.1 compatibility | `qwen-image-2.1-pro` | Only when requested or when its prompt rules are explicitly wanted |
| Poster, cover, UI, infographic, diagram, labels, typography | `og-image-2-standard` | `og-image-2-5-flare-standard` for quick drafts; `og-image-2-5-sunburst-standard` for final/dense-detail work |

## Economy rules

- Economy is the default priority. Do not upgrade merely because a higher-tier model exists.
- Use `qwen-image-3.0` for most single-image requests; it is the default value choice.
- Reserve `qwen-image-3.0-pro` for a stated final-deliverable, fine-material, or print-grade need.
- Use GPT-family routes only when typography, layout, UI, labels, or diagrams benefit from them. Among them, `og-image-2-standard` is the default; 2.5 variants require a fast-draft or high-detail reason.
- Never automatically A/B test models or generate extra sizes without the user's request.
- State the route chosen and the actual saved path after generating.

## Current Pi limitations

`generate_image` currently exposes only text-to-image: `prompt`, `filename`, `output_dir`, `provider`, `model`, `size`. It does not expose reference-image edits, masks, seeds, quality tiers, transparent background, SVG, or GIF. If the user asks for those, say what is available rather than pretending an unsupported mode ran.
