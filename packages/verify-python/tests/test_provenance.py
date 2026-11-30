"""spec/vectors/provenance.json, checked exactly as packages/verify/src/provenance.test.js does."""
import unittest

try:
    from . import support
except ImportError:  # run with the tests directory as the top level
    import support

from devicebasedauth_verify import VerificationError, provenance_made_with, validate_provenance_payload, verify_provenance

VECTORS = support.load_vectors("provenance.json")
JWKS = support.load_vectors("credentials.json")["jwks"]


class ProvenanceVectors(unittest.TestCase):
    def test_verify(self):
        self.assertGreater(len(VECTORS["verify"]), 20)
        for v in VECTORS["verify"]:
            with self.subTest(v["name"]):
                try:
                    payload = verify_provenance(v["statement"], jwks=JWKS, issuer=VECTORS["issuer"], **v["options"])["payload"]
                    got = {"ok": True, "kind": payload["source"]["kind"], "made_with": provenance_made_with(payload)}
                except VerificationError as error:
                    got = {"ok": False, "code": error.code}
                self.assertEqual(got, v["expected"])

    def test_not_an_object(self):
        self.assertEqual(validate_provenance_payload(None), ["payload must be an object"])


if __name__ == "__main__":
    unittest.main()
