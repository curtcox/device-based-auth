"""The Verifier's network constraints: timed DPoP nonces, signed address lists and DNS (the JS verifier's behaviour)."""
import json
import unittest

try:
    from . import support
except ImportError:
    import support

from devicebasedauth_verify import FetchResponse, Request, create_verifier, sign_jws

URL = "https://hashbin.org/api/content"
LIST_ID = "adl_PYTHONLIST01"
LIST_URI = f"https://status.devicebasedauth.org/v1/addresses/{LIST_ID}"


class Clock:
    def __init__(self, t=1795017600):
        self.t = t
        self.ms = t * 1000

    def __call__(self):
        return self.t


class NetVerifierTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.issuer = support.FakeIssuer(self.clock)
        self.list_cidrs = ["198.51.100.0/24"]
        self.dns_queries = []

    def fetch(self, url, method="GET", headers=None, body=None):
        if url == LIST_URI:
            now = self.clock()
            payload = {"iss": self.issuer.ISSUER, "sub": LIST_URI, "id": LIST_ID, "ver": 1, "iat": now, "exp": now + 86400, "cidrs": self.list_cidrs}
            return FetchResponse(200, sign_jws({"typ": "dba-addresses+jwt", "kid": self.issuer.signer["kid"]}, payload, self.issuer.signer["key"]).encode())
        if url.startswith("https://cloudflare-dns.com/dns-query?"):
            self.dns_queries.append(url)
            answer = [{"type": 1, "data": "192.0.2.44", "TTL": 60}] if "name=vpn.example.com&type=A" in url else []
            return FetchResponse(200, json.dumps({"Status": 0, "AD": False, "Answer": answer}).encode())
        return self.issuer.fetch(url, method=method, headers=headers, body=body)

    def verifier(self, **options):
        return create_verifier("hashbin.org", fetch=self.fetch, now=self.clock, **options)

    def ask(self, verifier, grants, ip, nonce=None):
        credential = self.issuer.credential(grants=grants, ver=2)
        request = Request("POST", URL, self.issuer.headers("POST", URL, credential=credential, nonce=nonce))
        return verifier.verify_request(request, action="hashbin:content:write", location={"network": {"ip": ip}})

    def test_named_lists_are_fetched_and_checked(self):
        grants = [{"actions": ["hashbin:content:write"], "net": {"client": {"addresses": {"lists": [{"id": LIST_ID, "uri": LIST_URI}]}}}}]
        verifier = self.verifier()
        self.assertTrue(self.ask(verifier, grants, "198.51.100.7")["allow"])
        denied = self.ask(verifier, grants, "203.0.113.1")
        self.assertEqual(denied["reasons"][0], ["address_not_allowed"])
        # Turned off, a list matches nothing.
        off = self.ask(self.verifier(address_lists=False), grants, "198.51.100.7")
        self.assertIn(f"address_list_unavailable:{LIST_ID}", off["reasons"][0])

    def test_dns_names_are_resolved_only_when_asked(self):
        grants = [{"actions": ["hashbin:content:write"], "net": {"client": {"addresses": {"dns": {"names": ["vpn.example.com"]}}}}}]
        self.assertIn("dns_unresolved:vpn.example.com", self.ask(self.verifier(), grants, "192.0.2.44")["reasons"][0])
        verifier = self.verifier(dns=True)
        self.assertTrue(self.ask(verifier, grants, "192.0.2.44")["allow"])
        self.assertTrue(self.ask(verifier, grants, "192.0.2.44")["allow"])
        self.assertEqual(len(self.dns_queries), 2)  # A and AAAA once, then from the cache

    def test_latency_is_timed_with_a_dpop_nonce(self):
        grants = [{"actions": ["hashbin:content:write"], "net": {"client": {"latency": {"max_rtt_ms": 40}}}}]
        verifier = self.verifier(rtt={"secret": bytes(range(32)), "now": lambda: self.clock.ms})
        first = self.ask(verifier, grants, "203.0.113.7")
        self.assertEqual((first["status"], first["code"], first["rtt"]), (401, "use_dpop_nonce", {"samples_left": 1}))
        self.assertEqual(first["headers"]["DPoP-Nonce"], first["dpop_nonce"])
        self.clock.ms += 12
        self.assertTrue(self.ask(verifier, grants, "203.0.113.7", nonce=first["dpop_nonce"])["allow"])
        # Too slow: refused for good (the one sample the grant allows is taken).
        slow = self.ask(verifier, grants, "203.0.113.7")
        self.clock.ms += 55
        refused = self.ask(verifier, grants, "203.0.113.7", nonce=slow["dpop_nonce"])
        self.assertEqual((refused["status"], refused["reasons"][0]), (403, ["rtt_exceeded"]))
        # A nonce issued to another address does not count.
        self.clock.ms += 1
        elsewhere = self.ask(verifier, grants, "198.51.100.9", nonce=first["dpop_nonce"])
        self.assertEqual(elsewhere["code"], "use_dpop_nonce")


if __name__ == "__main__":
    unittest.main()
