import json
import subprocess
import sys
import tempfile
import unittest
from email import policy
from email.parser import BytesParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent


class DraftTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.data = json.loads((ROOT / "example.json").read_text())

    def render(self):
        src = self.root / "input.json"
        src.write_text(json.dumps(self.data))
        return subprocess.run(
            [sys.executable, ROOT / "render.py", src, self.root / "out"],
            capture_output=True,
        )

    def test_draft(self):
        self.data["headline"] = "<b>Pass & shoot</b>"
        result = self.render()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(
            "&lt;b&gt;Pass &amp; shoot", (self.root / "out/Review.html").read_text()
        )
        message = BytesParser(policy=policy.default).parsebytes(
            (self.root / "out/Review.eml").read_bytes()
        )
        self.assertIsNone(message["To"])
        self.assertEqual(message["X-Unsent"], "1")
        self.assertIn("2 goals", message.get_body(("plain",)).get_content())
        self.assertNotEqual(self.render().returncode, 0)

    def test_unverified_clip(self):
        self.data["moments"][0][-1] = [["Watch", "https://example.org/unverified"]]
        self.assertIn(b"Invalid ALL PLAYS clip", self.render().stderr)

    def test_bad_score(self):
        self.data["games"][0][3] = -1
        self.assertNotEqual(self.render().returncode, 0)


if __name__ == "__main__":
    unittest.main()
