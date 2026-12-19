# General image prompt checklist

Adapted from the openly licensed OpenAI `skills/.system/imagegen` prompting guidance (Apache-2.0) for Pi's `generate_image` tool.

Use only the lines that materially help. If the brief is already specific, normalize it without adding new creative requirements.

```text
Use case: <photorealistic-natural | product-mockup | illustration-story | stylized-concept | scientific-educational | ads-marketing>
Asset type: <where the image is used>
Primary request: <the user's request>
Scene/backdrop: <setting>
Subject: <main subject>
Style/medium: <photo, illustration, 3D render, etc.>
Composition/framing: <viewpoint/crop/placement>
Lighting/mood: <source, direction, atmosphere>
Color palette: <only when relevant>
Text (verbatim): "<exact visible text, if any>"
Constraints: <must keep>
Avoid: <unwanted elements; no watermark unless requested>
```

Rules:
- Preserve exact user wording; do not invent extra characters, props, brands, or slogans.
- Quote in-image text verbatim and specify placement/typography when it matters.
- State negatives concretely.
- Iterate with one targeted change at a time, not a full rewrite.
- For a simple single-subject image, a short natural-language prompt is enough; do not force a huge template.
