"""Roles (spec/roles.md): fetched beside the credential's status list, checked and cached."""
import unittest

try:
    from . import support
except ImportError:
    import support
from devicebasedauth_verify import FetchResponse, Request, create_message, create_verifier, decode_jws, sign_jws

URL = "https://hashbin.org/api/content"
ROLE = "role_PORTALTEAM01"
ROLE_URI = f"https://devicebasedauth.org/status/v1/roles/{ROLE}"
LAPTOP, PHONE = "dk_" + "L" * 43, "dk_" + "P" * 43
GRANTS = [{"actions": ["hashbin:content:write"], "resources": [f"role:{ROLE}"]}]


class RoleVerifierTest(unittest.TestCase):
    def setUp(self):
        self.now = 1795000000
        self.issuer = support.FakeIssuer(lambda: self.now)
        self.body, self.fetches = {"max_members": 1, "members": [LAPTOP]}, 0

    def fetch(self, url, method="GET", headers=None, body=None):
        if url != ROLE_URI:
            return self.issuer.fetch(url, method=method, headers=headers, body=body)
        self.fetches += 1
        payload = {"iss": self.issuer.ISSUER, "sub": url, "id": ROLE, "ver": 1, "iat": self.now, "exp": self.now + 86400, **self.body}
        return FetchResponse(200, sign_jws({"typ": "dba-role+jwt", "kid": self.issuer.signer["kid"]}, payload, self.issuer.signer["key"]).encode())

    def ask(self, verifier, resource):
        request = Request("POST", URL, self.issuer.headers("POST", URL, credential=self.issuer.credential(grants=GRANTS)))
        return verifier.verify_request(request, action="hashbin:content:write", resource=resource)

    def test_a_grant_on_a_role_covers_its_members(self):
        verifier = create_verifier("hashbin.org", fetch=self.fetch, now=lambda: self.now)
        self.assertTrue(self.ask(verifier, f"device:{LAPTOP}")["allow"])
        self.assertEqual(self.ask(verifier, f"device:{PHONE}")["reasons"][0], ["resource_not_granted"])
        self.assertEqual(self.fetches, 1)
        off = create_verifier("hashbin.org", fetch=self.fetch, now=lambda: self.now, roles=False)
        self.assertEqual(self.ask(off, f"device:{LAPTOP}")["reasons"][0], ["resource_not_granted", f"role_unavailable:{ROLE}"])

    def test_a_message_about_a_member_of_the_role(self):
        verifier, credential = create_verifier("hashbin.org", fetch=self.fetch, now=lambda: self.now), self.issuer.credential(grants=GRANTS)

        def ask(dk):
            message = create_message(private_key=self.issuer.device_key, credential=decode_jws(credential)["payload"],
                                     act="hashbin:content:write", res=f"device:{dk}", to="hashbin.org", now=self.now)
            return verifier.verify_message(message, credential)["code"]
        self.assertEqual([ask(LAPTOP), ask(PHONE)], ["ok", "forbidden"])

    def test_read_role(self):
        verifier = create_verifier("hashbin.org", fetch=self.fetch, now=lambda: self.now)
        payload = verifier.verify(self.issuer.credential(grants=GRANTS))["payload"]
        self.assertEqual(verifier.read_role(ROLE, payload), {"max_members": 1, "members": [LAPTOP], "ver": 1})
        self.assertIsNone(verifier.read_role("role_x", payload))
        self.body = {"max_members": 1, "members": [LAPTOP, PHONE]}
        self.now += 3600
        self.assertIsNone(verifier.read_role(ROLE, payload))
