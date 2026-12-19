#!/usr/bin/env python3
"""Deterministic, offline cost-aware router for Pi's generate_image tool."""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

MODELS = {
    "qwen-image-3.0": ("aliyun-qwen", "qwen-3-general-default"),
    "qwen-image-3.0-pro": ("aliyun-qwen", "qwen-3-quality-final"),
    "qwen-image-2.1-pro": ("aliyun-qwen", "qwen-2.1-explicit"),
    "og-image-2-standard": ("tokenhub", "gpt-image-2-text-layout-standard"),
    "og-image-2-5-flare-standard": ("tokenhub", "gpt-image-2.5-fast-draft"),
    "og-image-2-5-sunburst-standard": ("tokenhub", "gpt-image-2.5-quality-detail"),
}

TEXT_LAYOUT_RE = re.compile(
    r"(海报|招贴|封面|主视觉|标题|标语|文案|排版|版式|字体|信息图|图表|图示|流程图|架构图|示意图|标注|图例|标签|包装设计|样机|界面|品牌识别|菜单|漫画|分镜|四格|多格|宣传页|横幅|易拉宝|幻灯片|学术图|论文图|"
    r"(?<![a-z])(?:poster|flyer|cover|banner|slogan|headline|typography|lettering|layout|infographic|flowchart|flow chart|diagram|schematic|mockup|ui|ux|wireframe|label|packaging|menu|comic|storyboard|multi-panel|slide|card|logo|wordmark)(?![a-z]))",
    re.IGNORECASE,
)
FAST_RE = re.compile(
    r"(快速|草稿|试稿|初稿|概念稿|预览|方向稿|无需终稿|不需要终稿|省钱|低成本|"
    r"(?<![a-z])(?:quick|fast|draft|rough|sketch|preview|ideate|brainstorm|cheap|budget|low-cost)(?![a-z]))",
    re.IGNORECASE,
)
QUALITY_RE = re.compile(
    r"(终稿|精修|高精度|高保真|印刷级|印刷|细节丰富|复杂细节|复杂材质|精细|关键视觉|主视觉终稿|"
    r"(?<![a-z])(?:final|high[- ]fidelity|high[- ]detail|detailed|print[- ]ready|production[- ]ready|premium|hero image)(?![a-z]))",
    re.IGNORECASE,
)
QWEN21_RE = re.compile(r"(qwen[\s_-]*image[\s_-]*2\.1|千问[\s_-]*2\.1|通义[\s_-]*2\.1|qwen[\s_-]*2\.1)", re.IGNORECASE)

ASPECT_SIZES = {
    "square": "1024x1024",
    "1:1": "1024x1024",
    "1024x1024": "1024x1024",
    "landscape": "1536x1024",
    "wide": "1536x1024",
    "3:2": "1536x1024",
    "16:9": "1536x1024",
    "1536x1024": "1536x1024",
    "portrait": "1024x1536",
    "tall": "1024x1536",
    "2:3": "1024x1536",
    "9:16": "1024x1536",
    "1024x1536": "1024x1536",
}


def template_hint(brief: str, task_class: str) -> str | None:
    if task_class != "text_layout":
        return None
    b = brief.lower()
    rules = [
        (r"爆炸图|exploded", "product-visuals/exploded-view-poster.md"),
        (r"品牌.*海报|品牌主海报|brand poster|品牌主视觉", "poster-and-campaigns/brand-poster.md"),
        (r"杂志|期刊|封面|\bcover\b", "poster-and-campaigns/editorial-cover.md"),
        (r"网页|落地页|landing|hero", "poster-and-campaigns/banner-hero.md"),
        (r"系统架构|架构图|architecture", "technical-diagrams/system-architecture.md"),
        (r"流程图|flowchart|步骤|step-by-step", "infographics/step-by-step-infographic.md"),
        (r"对比|comparison", "infographics/comparison-infographic.md"),
        (r"信息图|infographic|仪表盘|dashboard", "infographics/bento-grid-infographic.md"),
        (r"学术|论文|科研|scientific|research|机理", "academic-figures/scientific-schematic.md"),
        (r"界面|ui|app|chat|聊天|社交|social", "ui-mockups/social-interface-mockup.md"),
        (r"漫画|comic|分镜|storyboard", "storyboards-and-sequences/four-panel-comic.md"),
        (r"产品.*卡|电商|product card", "ui-mockups/product-card-overlay.md"),
        (r"海报|poster|活动|促销|slogan|标语", "typography-and-text-layout/title-safe-poster.md"),
    ]
    for pattern, path in rules:
        if re.search(pattern, b):
            return path
    return "typography-and-text-layout/title-safe-poster.md"


def route(brief: str, aspect: str = "square", priority: str | None = None, requested_model: str | None = None, task: str = "auto") -> dict:
    if aspect not in ASPECT_SIZES:
        raise ValueError(f"Unsupported aspect {aspect!r}; choose one of: {', '.join(sorted(ASPECT_SIZES))}")
    if requested_model and requested_model not in MODELS:
        raise ValueError(f"Model {requested_model!r} is not wired into Pi generate_image. Wired models: {', '.join(MODELS)}")
    if task not in {"auto", "general", "text_layout"}:
        raise ValueError("task must be auto, general, or text_layout")

    inferred_priority = "economy"
    # Do not treat negated requests such as "no need for a final/print version" as premium intent.
    quality_scan_text = re.sub(
        r"(不需要|无需|不用|不要|并非|(?<![a-z])(?:no need for|without|not)(?![a-z]))[^,.;，。；]{0,16}",
        " ",
        brief,
        flags=re.IGNORECASE,
    )
    if QUALITY_RE.search(quality_scan_text):
        inferred_priority = "quality"
    if FAST_RE.search(brief) and inferred_priority != "quality":
        inferred_priority = "fast"
    selected_priority = priority or inferred_priority
    if selected_priority not in {"economy", "fast", "quality"}:
        raise ValueError("priority must be economy, fast, or quality")

    if task == "auto":
        task_class = "text_layout" if TEXT_LAYOUT_RE.search(brief) else "general"
    else:
        task_class = task

    explicit_qwen21 = bool(QWEN21_RE.search(brief)) or requested_model == "qwen-image-2.1-pro"
    reasons = []
    use_garden = False
    hint = None

    if requested_model:
        model = requested_model
        reasons.append("User explicitly selected a wired model; honoring the explicit choice.")
    elif explicit_qwen21:
        model = "qwen-image-2.1-pro"
        reasons.append("Brief explicitly targets Qwen-Image-2.1 prompt rules or compatibility.")
    elif task_class == "text_layout":
        use_garden = True
        hint = template_hint(brief, task_class)
        if selected_priority == "quality":
            model = "og-image-2-5-sunburst-standard"
            reasons.append("Text/layout task with final or detailed-quality priority: GPT Image 2.5 Sunburst.")
        elif selected_priority == "fast":
            model = "og-image-2-5-flare-standard"
            reasons.append("Text/layout task with a quick-draft or budget priority: GPT Image 2.5 Flare.")
        else:
            model = "og-image-2-standard"
            reasons.append("Text-heavy layout task: GPT Image 2 standard is the economical GPT-family default.")
    elif selected_priority == "quality":
        model = "qwen-image-3.0-pro"
        reasons.append("General image with final/print/detail priority: escalate to Qwen-Image-3.0 Pro.")
    else:
        model = "qwen-image-3.0"
        reasons.append("General image without a premium requirement: use the economical Qwen-Image-3.0 default.")

    if model.startswith("qwen-image-2.1"):
        prompt_layer = "qwen-image-2.1-prompter"
    elif model.startswith("og-"):
        prompt_layer = "garden-gpt-image-2"
        use_garden = True
        if hint is None:
            hint = template_hint(brief, "text_layout")
    else:
        prompt_layer = "general-imagegen"

    provider, tier = MODELS[model]
    return {
        "brief": brief,
        "route": {
            "provider": provider,
            "model": model,
            "tier": tier,
            "size": ASPECT_SIZES[aspect],
            "aspect": aspect,
            "task_class": task_class,
            "priority": selected_priority,
            "priority_source": "explicit" if priority else "inferred",
            "prompt_layer": prompt_layer,
            "use_garden_gpt_image_2_skill": use_garden,
            "template_hint": hint,
            "reason": " ".join(reasons),
            "budget_policy": "single paid call; no automatic variants; retry only one targeted attempt on a required-element failure",
        },
    }


def main() -> int:
    p = argparse.ArgumentParser(description="Route a text-to-image brief to Pi's wired image models.")
    p.add_argument("--brief", required=True)
    p.add_argument("--aspect", default="square")
    p.add_argument("--priority", choices=["economy", "fast", "quality"])
    p.add_argument("--requested-model", choices=list(MODELS))
    p.add_argument("--task", choices=["auto", "general", "text_layout"], default="auto")
    p.add_argument("--log")
    p.add_argument("--test-id")
    args = p.parse_args()
    try:
        result = route(args.brief, args.aspect, args.priority, args.requested_model, args.task)
    except ValueError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2
    if args.log:
        entry = {"timestamp": dt.datetime.now(dt.timezone.utc).isoformat(), "test_id": args.test_id, **result}
        log_path = Path(args.log)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
