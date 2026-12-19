# Vendored prompt guidance (read-only references)

Only prompt guidance and templates are vendored here. Upstream scripts were intentionally omitted from this Pi skill and must not be invoked by this skill.

## ConardLi/garden-skills — gpt-image-2

- Source: https://github.com/ConardLi/garden-skills/tree/main/skills/gpt-image-2
- Commit: `bd5d426380cf7cded41104f271a819be55c6068b`
- License: MIT (see `gpt-image-2/LICENSE`)
- Use here: Mode B host-native prompt templates only. The Pi `generate_image` tool performs generation.

## iamyoki/qwen-image-2.1-skill — qwen-image-2-1-prompter

- Source: https://github.com/iamyoki/qwen-image-2.1-skill/tree/main/skills/qwen-image-2-1-prompter
- Commit: `32b8100e70299b56478a35a9f1d5703605cdba46`
- License: Apache-2.0 (see `qwen-image-2-1-prompter/LICENSE`)
- Use here: observer-style T2I prompt rewriting for the explicit qwen-image-2.1-pro route only.
