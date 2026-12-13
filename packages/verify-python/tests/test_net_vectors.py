"""spec/vectors/net.json: RTT nonces and signed address lists, the same strings and answers as the JS library."""
import json
import pathlib
import unittest

try:
    from . import support  # noqa: F401 - puts src/ on the path
except ImportError:
    import support  # noqa: F401

from devicebasedauth_verify import create_rtt_challenger, unb64u, verify_address_list

ROOT = pathlib.Path(__file__).resolve().parents[3]
VECTORS = json.loads((ROOT / "spec/vectors/net.json").read_text())
FIXTURE = json.loads((ROOT / "spec/vectors/credentials.json").read_text())


def at(ms):
    return create_rtt_challenger(unb64u(VECTORS["rtt"]["secret"]), now=lambda: ms)


class RttNonceVectors(unittest.TestCase):
    def test_issues_the_same_nonces(self):
        for item in VECTORS["rtt"]["issues"]:
            a = item["args"]
            with self.subTest(args=a):
                nonce = at(VECTORS["rtt"]["issued_ms"]).issue(a["jkt"], a["peer"], samples=a.get("samples", 0), best_ms=a.get("best_ms"))
                self.assertEqual(nonce, item["nonce"])

    def test_checks_like_the_reference(self):
        for item in VECTORS["rtt"]["checks"]:
            i = item["input"]
            with self.subTest(item["name"]):
                self.assertEqual(at(i["now_ms"]).check(item["nonce"], i["jkt"], i["peer"]), item["expected"])


class AddressListVectors(unittest.TestCase):
    def test_verifies_like_the_reference(self):
        for item in VECTORS["address_lists"]:
            with self.subTest(item["name"]):
                self.assertEqual(verify_address_list(item["jwt"], keys=FIXTURE["jwks"], **item["input"]), item["expected"])


if __name__ == "__main__":
    unittest.main()
