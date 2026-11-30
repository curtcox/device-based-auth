"""spec/vectors/web-bot-auth.json, checked exactly as packages/verify/src/web-bot-auth.test.js does."""
import unittest

try:
    from . import support
except ImportError:  # run with the tests directory as the top level
    import support

from devicebasedauth_verify import ed25519_thumbprint, verify_web_bot_auth

VECTORS = support.load_vectors("web-bot-auth.json")


class WebBotAuthVectors(unittest.TestCase):
    def test_verify(self):
        for v in VECTORS["verify"]:
            with self.subTest(v["name"]):
                r = v["request"]
                result = verify_web_bot_auth(r["method"], r["url"], r["headers"], VECTORS["directories"], now=v["now"])
                self.assertEqual({k: result.get(k) for k in v["expected"]}, v["expected"])

    def test_key_ids(self):
        self.assertEqual(ed25519_thumbprint(VECTORS["directories"]["https://chatgpt.com"]["keys"][0]), VECTORS["keyids"]["chatgpt"])
        with self.assertRaises(ValueError):
            ed25519_thumbprint({"kty": "EC"})


if __name__ == "__main__":
    unittest.main()
