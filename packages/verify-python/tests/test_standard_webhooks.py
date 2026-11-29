"""spec/vectors/standard-webhooks.json, checked exactly as packages/verify/src/standard-webhooks.test.js does."""
import unittest

try:
    from . import support
except ImportError:  # run with the tests directory as the top level
    import support

from devicebasedauth_verify import new_webhook_secret, sign_standard_webhook, verify_standard_webhook

VECTORS = support.load_vectors("standard-webhooks.json")


class StandardWebhookVectors(unittest.TestCase):
    def test_sign(self):
        for v in VECTORS["sign"]:
            with self.subTest(v.get("note") or v["id"]):
                self.assertEqual(sign_standard_webhook(v["secret"], v["id"], v["timestamp"], v["body"])["webhook-signature"], v["signature"])

    def test_verify(self):
        for v in VECTORS["verify"]:
            with self.subTest(v["name"]):
                result = verify_standard_webhook(v["headers"], v["body"], v["secrets"], now=v["now"], tolerance=VECTORS["tolerance_s"])
                got = {"ok": result["ok"]} if v["expected"]["ok"] else {"ok": result["ok"], "reason": result.get("reason")}
                self.assertEqual(got, v["expected"])

    def test_round_trip_and_refusals(self):
        secret = new_webhook_secret()
        signed = sign_standard_webhook(secret, "evt_1", 100, "{}")
        self.assertTrue(verify_standard_webhook(signed, "{}", secret, now=100)["ok"])
        with self.assertRaises(ValueError):
            sign_standard_webhook("nope", "a", 1, "")
        with self.assertRaises(ValueError):
            sign_standard_webhook(secret, "a.b", 1, "")


if __name__ == "__main__":
    unittest.main()
