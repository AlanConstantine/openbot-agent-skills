import importlib.util
from pathlib import Path
import unittest

ROUTER = Path(__file__).resolve().parents[1] / "scripts" / "route.py"
spec = importlib.util.spec_from_file_location("smart_imagegen_router", ROUTER)
route_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(route_mod)
route = route_mod.route


class RouterTests(unittest.TestCase):
    def assertRoute(self, brief, expected_model, expected_size=None, **kwargs):
        result = route(brief, **kwargs)["route"]
        self.assertEqual(result["model"], expected_model)
        if expected_size:
            self.assertEqual(result["size"], expected_size)
        return result

    def test_general_default(self):
        r = self.assertRoute("清晨窗边咖啡和笔记本，自然光摄影", "qwen-image-3.0", "1024x1024")
        self.assertEqual(r["provider"], "aliyun-qwen")
        self.assertFalse(r["use_garden_gpt_image_2_skill"])

    def test_general_quality(self):
        r = self.assertRoute("印刷级终稿：复杂材质机械腕表机芯微距特写", "qwen-image-3.0-pro", "1536x1024", aspect="landscape")
        self.assertEqual(r["priority"], "quality")

    def test_text_layout_economy(self):
        r = self.assertRoute("为品牌 MORNING BREW 设计竖版海报，标题必须清晰", "og-image-2-standard", "1024x1536", aspect="portrait")
        self.assertTrue(r["use_garden_gpt_image_2_skill"])
        self.assertEqual(r["template_hint"], "poster-and-campaigns/brand-poster.md")

    def test_text_layout_fast(self):
        r = self.assertRoute("快速出一张活动海报草稿，标题 NIGHT MARKET，用于预览方向", "og-image-2-5-flare-standard")
        self.assertEqual(r["priority"], "fast")

    def test_negated_quality_does_not_upgrade_fast(self):
        r = self.assertRoute("快速出一张草稿海报，不需要终稿", "og-image-2-5-flare-standard")
        self.assertEqual(r["priority"], "fast")

    def test_text_layout_quality(self):
        r = self.assertRoute("高精度终稿信息图海报：COFFEE FLAVOR WHEEL，细节丰富", "og-image-2-5-sunburst-standard")
        self.assertEqual(r["priority"], "quality")
        self.assertEqual(r["template_hint"], "infographics/bento-grid-infographic.md")

    def test_explicit_qwen21(self):
        r = self.assertRoute("按 Qwen-Image-2.1 官方规范生成茶叶礼盒产品摄影", "qwen-image-2.1-pro")
        self.assertEqual(r["prompt_layer"], "qwen-image-2.1-prompter")

    def test_requested_model_overrides(self):
        r = self.assertRoute("随便画一只猫", "og-image-2-5-flare-standard", requested_model="og-image-2-5-flare-standard")
        self.assertEqual(r["priority_source"], "inferred")

    def test_unsupported_requested_model_rejected(self):
        with self.assertRaises(ValueError):
            route("画一只猫", requested_model="qwen-image-2.0")

    def test_aspect_sizes(self):
        self.assertRoute("a cat", "qwen-image-3.0", "1024x1024", aspect="square")
        self.assertRoute("a cat", "qwen-image-3.0", "1536x1024", aspect="landscape")
        self.assertRoute("a cat", "qwen-image-3.0", "1024x1536", aspect="portrait")


if __name__ == "__main__":
    unittest.main()
