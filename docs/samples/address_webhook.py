"""An address webhook (task B10 N6) in Python: your own service that says which network addresses may act.

A grant names it in net.client.addresses.webhook. During an online decision (/authorize), when
the grant's other address sources do not allow the caller's address, devicebasedauth.org POSTs it
a signed check (typ dba-addrcheck+jwt, signed with an issuer key from the JWKS) and waits at most
3 seconds for a JWS signed with this service's key (typ dba-addrcheck-answer+jwt):
{"jti": ..., "allow": true | false, "cache_s": ...}. Anything else, or nothing, denies.
Spec: spec/events.md section 6a. The JWS helpers are gate_webhook.py's.

    pip install cryptography requests
    DBA_ORIGIN=http://localhost:8787 python3 docs/samples/address_webhook.py

It prints its URL and public key as one JSON line; register them as the gate:
    POST /api/v1/gates {"kind": "webhook", "purpose": "address", "label": "...", "url": URL, "public_jwk": JWK}
Then one line {"asked": ADDRESS} for each check it answers.

This sample's policy: allow 203.0.113.0/24, refuse everything else.
"""
import ipaddress
import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import requests
from cryptography.hazmat.primitives.asymmetric import ec

from gate_webhook import b64u, unb64u, verify_es256, sign_es256

ORIGIN = os.environ.get("DBA_ORIGIN", "https://devicebasedauth.org").rstrip("/")
ALLOWED = ipaddress.ip_network("203.0.113.0/24")


class AddressService:
    def __init__(self, origin: str, allow, cache_seconds: int = 60):
        self.origin = origin
        self.allow = allow
        self.cache_seconds = cache_seconds
        # The key answers are signed with. A real service keeps it (and registers its public half
        # once); this sample makes a fresh one each run.
        self.key = ec.generate_private_key(ec.SECP256R1())
        numbers = self.key.public_key().public_numbers()
        self.public_jwk = {"kty": "EC", "crv": "P-256", "x": b64u(numbers.x.to_bytes(32, "big")), "y": b64u(numbers.y.to_bytes(32, "big"))}
        self.jwks = None
        service = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802 (http.server's naming)
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode().strip()
                try:
                    check = service.verify(body)
                except ValueError as error:
                    data = json.dumps({"error": str(error)}).encode()
                    return self.reply(400, "application/json", data)
                print(json.dumps({"asked": check.get("addr")}), flush=True)
                answer = {"jti": check["jti"], "allow": service.allow(check) is True, "cache_s": service.cache_seconds}
                self.reply(200, "application/jwt", sign_es256({"typ": "dba-addrcheck-answer+jwt"}, answer, service.key).encode())

            def reply(self, status, content_type, data):
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *args):  # keep the sample's output to what it promises
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://localhost:{self.server.server_address[1]}/dba-address"

    def verify(self, jws: str) -> dict:
        """Check a dba-addrcheck+jwt: issuer key from the JWKS, issuer, audience (our URL) and expiry."""
        try:
            header = json.loads(unb64u(jws.split(".")[0]))
            payload = json.loads(unb64u(jws.split(".")[1]))
        except Exception:
            raise ValueError("not a compact JWS")
        if header.get("typ") != "dba-addrcheck+jwt" or header.get("alg") != "ES256":
            raise ValueError(f"unexpected typ {header.get('typ')}")
        if self.jwks is None:
            self.jwks = requests.get(f"{self.origin}/.well-known/jwks.json", timeout=10).json()
        key = next((k for k in self.jwks["keys"] if k.get("kid") == header.get("kid")), None)
        if key is None or not verify_es256(jws, key):
            raise ValueError("signature does not verify")
        if payload.get("iss") != self.origin:
            raise ValueError(f"unexpected issuer {payload.get('iss')}")
        if payload.get("aud") != self.url:
            raise ValueError("this check is for another service")
        if payload.get("exp", 0) < time.time():
            raise ValueError("this check has expired")
        return payload

    def serve_forever(self):
        self.server.serve_forever()


def policy(check: dict) -> bool:
    # The address is the caller's: parse it, never trust its text further.
    try:
        return ipaddress.ip_address(str(check.get("addr"))) in ALLOWED
    except ValueError:
        return False


if __name__ == "__main__":
    service = AddressService(ORIGIN, policy)
    print(json.dumps({"url": service.url, "public_jwk": service.public_jwk}), flush=True)
    service.serve_forever()
