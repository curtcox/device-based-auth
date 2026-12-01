"""The same frozen site-event vectors as the JS and Go verifiers."""
import unittest
try:
    from . import support
except ImportError:
    import support
from devicebasedauth_verify import VerificationError, verify_site_event, validate_site_event_payload

VECTORS = support.load_vectors("site-events.json")
JWKS = support.load_vectors("credentials.json")["jwks"]

class SiteEventVectors(unittest.TestCase):
    def test_vectors(self):
        self.assertGreaterEqual(len(VECTORS["cases"]), 47)
        for case in VECTORS["cases"]:
            with self.subTest(case["name"]):
                options = {"jwks": JWKS, "issuer": VECTORS["issuer"], "account": VECTORS["account"], "now": VECTORS["now"], **case["options"]}
                try:
                    verify_site_event(case["event"], **options)
                    got = {"valid": True}
                except VerificationError as error:
                    got = {"valid": False, "code": error.code}
                self.assertEqual(got, case["expected"])

    def test_trusted_key_boundary(self):
        options = {"issuer": VECTORS["issuer"], "account": VECTORS["account"], "now": VECTORS["now"]}
        for keys, code in [(JWKS["keys"] * 2, "unknown_kid"), ([{"kid": JWKS["keys"][0]["kid"], "kty": "bad"}], "invalid_signature")]:
            with self.assertRaises(VerificationError) as caught:
                verify_site_event(VECTORS["cases"][0]["event"], jwks={"keys": keys}, **options)
            self.assertEqual(caught.exception.code, code)
        self.assertEqual(validate_site_event_payload(None), ["payload must be an object"])
