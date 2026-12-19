# smart-imagegen

A Pi skill that routes text-to-image briefs across the six models wired into Pi's `generate_image` tool, prioritizing the cheapest suitable model and using ConardLi `garden-skills`' `gpt-image-2` templates for layout-heavy work.

## Files

- `SKILL.md` — skill instructions
- `scripts/route.py` — deterministic offline router and JSONL logger
- `references/routing.md` — model table and budget guardrails
- `references/prompting-checklist.md` — compact general prompt schema
- `references/vendor/gpt-image-2/` — vendored ConardLi templates (MIT)
- `references/vendor/qwen-image-2-1-prompter/` — vendored Qwen-Image-2.1 prompt rules (Apache-2.0)
- `tests/test_router.py` — router unit tests

## Install to Pi

Copy this directory to `~/.pi/agent/skills/smart-imagegen` (Pi reads `SKILL.md` at the top level). The router itself has no third-party dependencies:

```bash
python3 -m unittest discover -s tests -v
```

## Tested

- Router unit tests: 10/10 passing.
- Live Pi `generate_image` check on 2026-12-19: all six wired models returned openable images at the routed sizes, with text/layout routes hitting the expected garden-skills templates.

Actual image generation depends on the host's `generate_image` tool and model credentials. This repository only ships routing logic, prompts, templates, and tests.
