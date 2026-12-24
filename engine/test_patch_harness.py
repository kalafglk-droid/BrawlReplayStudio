import unittest
from patch_harness import patch_text

INIT = '''        players.append({"e": e, "body": body, "drone": d, "f": None, "lives": lives, "kos": [], "let_go": [],
                        "weapon": None})'''
TRACE = '''        if all(p["body"]["state"] == 7 for p in players):'''
RET = '''    return {p["e"]["id"]: {"kos": p["kos"], "let_go": p["let_go"], "hits": p.get("hits", []),
                           "items": p.get("items", [])} for p in players}'''

class PatcherTests(unittest.TestCase):
    def test_adds_trace_capture_and_return(self):
        source = "def play():\n    for _ in range(1):\n" + INIT + "\n" + TRACE + "\n            break\n" + RET
        patched, changed = patch_text(source)
        self.assertTrue(changed)
        self.assertIn('"trace": []', patched)
        self.assertIn('Brawl Replay Studio: capture', patched)
        self.assertIn('"trace": p["trace"]', patched)
        compile(patched, "fixture.py", "exec")

    def test_is_idempotent(self):
        source = "def play():\n    for _ in range(1):\n" + INIT + "\n" + TRACE + "\n            break\n" + RET
        patched, _ = patch_text(source)
        again, changed = patch_text(patched)
        self.assertFalse(changed)
        self.assertEqual(patched, again)

    def test_refuses_unknown_upstream_shape(self):
        with self.assertRaises(RuntimeError):
            patch_text("def play():\n    pass\n")

if __name__ == "__main__":
    unittest.main()
