"""The Verifier fetches named area and hours lists (spec/lists.md §2), as the JS verifier does."""
import unittest

try:
    from . import support
except ImportError:  # run as a script
    import support

from devicebasedauth_verify import FetchResponse, Request, create_verifier, sign_jws

URL = "https://hashbin.org/api/content"
AREA = "arl_OFFICES001"
HOURS = "hrl_OPENING01"
AREA_URI = f"https://status.devicebasedauth.org/v1/areas/{AREA}"
HOURS_URI = f"https://status.devicebasedauth.org/v1/hours/{HOURS}"


class Clock:
    def __init__(self, t=1795014000):  # Wednesday 15:00 UTC
        self.t = t

    def __call__(self):
        return self.t


class NamedListVerifierTest(unittest.TestCase):
    def setUp(self):
        self.clock = Clock()
        self.issuer = support.FakeIssuer(self.clock)
        self.areas = [{"lat": 38.627, "lon": -90.199, "radius_m": 50000}]
        self.typ = "dba-areas+jwt"

    def fetch(self, url, method="GET", headers=None, body=None):
        now = self.clock()
        base = {"iss": self.issuer.ISSUER, "sub": url, "ver": 1, "iat": now, "exp": now + 86400}
        if url == AREA_URI:
            payload, typ = {**base, "id": AREA, "areas": self.areas}, self.typ
        elif url == HOURS_URI:
            payload, typ = {**base, "id": HOURS, "tz": "America/Chicago", "windows": [{"days": ["wed"], "from": "08:00", "to": "10:00"}]}, "dba-hours+jwt"
        else:
            return self.issuer.fetch(url, method=method, headers=headers, body=body)
        return FetchResponse(200, sign_jws({"typ": typ, "kid": self.issuer.signer["kid"]}, payload, self.issuer.signer["key"]).encode())

    def ask(self, verifier, grants, network):
        credential = self.issuer.credential(grants=grants, ver=2)
        request = Request("POST", URL, self.issuer.headers("POST", URL, credential=credential))
        return verifier.verify_request(request, action="hashbin:content:write", location={"network": network})

    def test_area_lists_are_fetched_and_checked(self):
        grants = [{"actions": ["hashbin:content:write"], "where": {"source": "network", "lists": [{"id": AREA, "uri": AREA_URI}]}}]
        verifier = create_verifier("hashbin.org", fetch=self.fetch, now=self.clock)
        self.assertTrue(self.ask(verifier, grants, {"lat": 38.7, "lon": -90.3})["allow"])
        self.assertEqual(self.ask(verifier, grants, {"lat": 41.88, "lon": -87.63})["reasons"][0], ["outside_location:network"])
        off = create_verifier("hashbin.org", fetch=self.fetch, now=self.clock, area_lists=False)
        self.assertEqual(self.ask(off, grants, {"lat": 38.7, "lon": -90.3})["reasons"][0], ["outside_location:network", f"area_list_unavailable:{AREA}"])

    def test_a_list_of_another_kind_is_refused(self):
        self.typ = "dba-addresses+jwt"
        grants = [{"actions": ["hashbin:content:write"], "where": {"source": "network", "lists": [{"id": AREA, "uri": AREA_URI}]}}]
        verifier = create_verifier("hashbin.org", fetch=self.fetch, now=self.clock)
        self.assertIn(f"area_list_unavailable:{AREA}", self.ask(verifier, grants, {"lat": 38.7, "lon": -90.3})["reasons"][0])

    def test_hours_lists_are_fetched_and_checked(self):
        grants = [{"actions": ["hashbin:content:write"], "when": {"lists": [{"id": HOURS, "uri": HOURS_URI}]}}]
        verifier = create_verifier("hashbin.org", fetch=self.fetch, now=self.clock)
        self.assertTrue(self.ask(verifier, grants, {})["allow"])
        self.clock.t += 3 * 3600
        self.assertEqual(self.ask(verifier, grants, {})["reasons"][0], ["outside_time_window"])


if __name__ == "__main__":
    unittest.main()
