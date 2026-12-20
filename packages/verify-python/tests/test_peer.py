"""Peer authentication (spec/peers.md): the shared vectors, and handshakes through a verifier."""
import unittest

from cryptography.hazmat.primitives.asymmetric import ec

try:
    from . import support
except ImportError:
    import support
from devicebasedauth_verify import (FetchResponse, Peer, Request, VerificationError, create_proof, create_server_proof, create_verifier,
                                    decode_jws, export_public_jwk, jwk_thumbprint, sign_jws, verify_peer_proof, verify_server_proof)

ROLE = "role_PORTALTEAM01"
IS_PORTAL = {"names": [f"role:{ROLE}"]}
MAY_WRITE = {"action": "hashbin:content:write"}
URL = "https://hashbin.org/api/content"


class PeerVectors(unittest.TestCase):
    def test_vectors(self):
        valid = next(c for c in support.load_vectors("credentials.json")["credentials"] if c["name"] == "valid credential")
        credential = decode_jws(valid["jws"])["payload"]
        cases = support.load_vectors("peers.json")["cases"]
        self.assertGreater(len(cases), 30)
        for case in cases:
            with self.subTest(case["name"]):
                try:
                    verify_peer_proof(case["proof"], credential=credential, **case["expect"], now=case["now"])
                    result = {"valid": True}
                except VerificationError as error:
                    result = {"valid": False, "code": error.code}
                self.assertEqual(result, case["expected"])


class PeerTest(unittest.TestCase):
    def setUp(self):
        self.now = 1795000000
        self.issuer = support.FakeIssuer(lambda: self.now)
        self.portal, self.laptop = self.device(5, "hashbin:content:read"), self.device(6, "hashbin:content:write")
        self.members = [self.portal["name"][7:]]
        self.verifier = create_verifier("hashbin.org", fetch=self.fetch, now=lambda: self.now)

    def device(self, idx, action):
        key = ec.generate_private_key(ec.SECP256R1())
        jkt = jwk_thumbprint(export_public_jwk(key.public_key()))
        cid = f"crd_PEERTEST000{idx}"
        credential = self.issuer.credential(grants=[{"actions": [action]}], idx=idx, cid=cid, jti=f"{cid}.1", cnf={"jkt": jkt})
        return {"key": key, "credential": credential, "name": f"device:dk_{jkt}"}

    def fetch(self, url, method="GET", headers=None, body=None):
        if "/roles/" not in url:
            return self.issuer.fetch(url, method=method, headers=headers, body=body)
        if self.members is None:
            return FetchResponse(503, b"")
        payload = {"iss": self.issuer.ISSUER, "sub": url, "id": ROLE, "ver": 1, "iat": self.now, "exp": self.now + 86400, "max_members": 1, "members": self.members}
        return FetchResponse(200, sign_jws({"typ": "dba-role+jwt", "kid": self.issuer.signer["kid"]}, payload, self.issuer.signer["key"]).encode())

    def side(self, who, expect, **extra):
        return Peer(verifier=self.verifier, private_key=who["key"], credential=who["credential"], now=lambda: self.now, **expect, **extra)

    def test_both_learn_who_the_other_is(self):
        a, b = self.side(self.laptop, IS_PORTAL), self.side(self.portal, MAY_WRITE)
        seen = a.finish(b.answer(a.hello()))
        self.assertTrue(seen["allow"])
        self.assertEqual(seen["from"], self.portal["name"][7:])
        accepted = b.accept(seen["finish"])
        self.assertTrue(accepted["allow"])
        self.assertEqual(accepted["from"], self.laptop["name"][7:])

    def test_refusals(self):
        a, b = self.side(self.portal, {"names": [self.laptop["name"]]}), self.side(self.laptop, MAY_WRITE)
        self.assertEqual(b.accept(a.finish(b.answer(a.hello()))["finish"])["code"], "forbidden")
        a, b = self.side(self.portal, IS_PORTAL), self.side(self.laptop, MAY_WRITE)
        seen = a.finish(b.answer(a.hello()))
        self.assertEqual(seen["code"], "wrong_peer")
        self.assertNotIn("finish", seen)
        a, b = self.side(self.laptop, IS_PORTAL, binding="c1"), self.side(self.portal, MAY_WRITE, binding="c2")
        self.assertEqual(a.finish(b.answer(a.hello()))["code"], "wrong_channel")
        with self.assertRaises(VerificationError) as caught:
            self.side(self.portal, MAY_WRITE).answer(self.side(self.portal, MAY_WRITE).hello())
        self.assertEqual(caught.exception.code, "own_device")
        with self.assertRaises(RuntimeError):
            a.hello()
        for wrong in ({}, {"names": []}, {"names": ["hashbin.org"]}, {"action": "hashbin:*"}):
            with self.assertRaises(ValueError):
                self.side(self.laptop, wrong)
        self.members = None
        a, b = self.side(self.laptop, {"names": ["role:role_PORTALTEAM01"]}), self.side(self.portal, MAY_WRITE)
        self.now += 3600 - 1  # past every cached copy, and before the credentials end
        self.assertEqual((seen := a.finish(b.answer(a.hello())))["code"], "role_unavailable")
        self.assertEqual(seen["status"], 503)

    def test_a_server_over_http(self):
        dpop = create_proof(private_key=self.laptop["key"], method="POST", url=URL, credential=self.laptop["credential"], now=self.now)
        auth = self.verifier.authenticate_request(Request("POST", URL, {"Authorization": f"DBA {self.laptop['credential']}", "DPoP": dpop}))
        headers = create_server_proof(private_key=self.portal["key"], credential=self.portal["credential"], auth=auth, url=URL, now=self.now)

        def check(sent=headers, url=URL):
            return verify_server_proof(sent, verifier=self.verifier, credential=self.laptop["credential"], dpop=dpop, url=url, now=self.now, **IS_PORTAL)
        self.assertEqual(check()["from"], self.portal["name"][7:])
        self.assertEqual(check(url="https://hashbin.org/other")["code"], "wrong_channel")
        self.assertEqual(check({})["code"], "server_proof_required")
