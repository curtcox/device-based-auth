"""Web Bot Auth (RFC 9421 HTTP Message Signatures, the IETF web-bot-auth profile) verification, a
port of packages/verify/src/web-bot-auth.js that passes spec/vectors/web-bot-auth.json.

An agent browser signs "@authority" (and "signature-agent" when it sends that header) with
Ed25519, tag "web-bot-auth", created/expires at most a day apart, and keyid the RFC 7638
thumbprint of a key in its directory. Directories are passed in as data; fetching and caching them
is the caller's job. Signature-Agent may be an item ("https://chatgpt.com", covered as
"signature-agent") or a dictionary (g="https://agent.bot.goog", covered as
"signature-agent";key="g"). A good signature proves which agent sent the request, not which person it
acts for."""
import base64
import hashlib
import json
import re
import time
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

WEB_BOT_AUTH_TAG = "web-bot-auth"
WEB_BOT_AUTH_MAX_VALIDITY_S = 86_400
WEB_BOT_AUTH_SKEW_S = 60
WEB_BOT_AUTH_DIRECTORY_PATH = "/.well-known/http-message-signatures-directory"
KNOWN_AGENTS = {
    "https://chatgpt.com": {"name": "ChatGPT agent", "vendor": "openai"},
    "https://agent.bot.goog": {"name": "Google agent", "vendor": "google"},
}

_COMPONENTS = {"@method", "@authority", "@scheme", "@path", "@query"}
_HEADER_NAME = re.compile(r"^[a-z0-9!#$%&'*+\-.^_`|~]+$")
_KEY = re.compile(r"[a-z*][a-z0-9_\-.*]*")
_INT = re.compile(r"-?\d{1,15}(?![.\d])")
_TOKEN = re.compile(r"[A-Za-z*][!#$%&'*+\-.^_`|~:/A-Za-z0-9]*")
_B64 = re.compile(r"^[A-Za-z0-9+/]*={0,2}$")


class _Malformed(ValueError):
    pass


class _Token(str):
    pass


class _Bytes(str):
    pass


class _Reader:
    """The RFC 8941 pieces RFC 9421 uses; raises _Malformed on anything else."""

    def __init__(self, text):
        self.t, self.i = text, 0

    def _ch(self):
        return self.t[self.i] if self.i < len(self.t) else ""

    def _ws(self):
        while self._ch() in (" ", "\t") and self._ch():
            self.i += 1

    def _match(self, pattern):
        m = pattern.match(self.t, self.i)
        if not m:
            raise _Malformed()
        self.i = m.end()
        return m.group(0)

    def _string(self):
        if self._ch() != '"':
            raise _Malformed()
        out = []
        self.i += 1
        while self.i < len(self.t):
            c = self.t[self.i]
            if c == "\\":
                self.i += 1
                n = self._ch()
                if n not in ('"', "\\") or not n:
                    raise _Malformed()
                out.append(n)
            elif c == '"':
                self.i += 1
                return "".join(out)
            elif c < " " or c > "~":
                raise _Malformed()
            else:
                out.append(c)
            self.i += 1
        raise _Malformed()

    def _bare(self):
        c = self._ch()
        if c == '"':
            return self._string()
        if c == ":":
            end = self.t.find(":", self.i + 1)
            if end < 0:
                raise _Malformed()
            value = self.t[self.i + 1:end]
            self.i = end + 1
            if not _B64.match(value):
                raise _Malformed()
            return _Bytes(value)
        m = _INT.match(self.t, self.i)
        if m:
            self.i = m.end()
            return int(m.group(0))
        m = _TOKEN.match(self.t, self.i)
        if m:
            self.i = m.end()
            return _Token(m.group(0))
        if c == "?" and self.t[self.i + 1:self.i + 2] in ("0", "1"):
            self.i += 2
            return self.t[self.i - 1] == "1"
        raise _Malformed()

    def _params(self):
        out = {}
        while self._ch() == ";":
            self.i += 1
            self._ws()
            key = self._match(_KEY)
            value = True
            if self._ch() == "=":
                self.i += 1
                value = self._bare()
            out[key] = value
        return out

    def _member(self):
        if self._ch() != "(":
            return self._bare(), self._params()
        self.i += 1
        items = []
        while True:
            self._ws()
            if self._ch() == ")":
                self.i += 1
                break
            items.append((self._bare(), self._params()))
            if self._ch() not in (" ", ")"):
                raise _Malformed()
        return items, self._params()

    def dictionary(self):
        out = {}
        self._ws()
        while self.i < len(self.t):
            key = self._match(_KEY)
            if self._ch() == "=":
                self.i += 1
                out[key] = self._member()
            else:
                out[key] = (True, self._params())
            self._ws()
            if self.i >= len(self.t):
                break
            if self._ch() != ",":
                raise _Malformed()
            self.i += 1
            self._ws()
            if self.i >= len(self.t):
                raise _Malformed()
        return out

    def item(self):
        self._ws()
        value = self._member()
        self._ws()
        if self.i != len(self.t):
            raise _Malformed()
        return value


def _quote(s):
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def _serialize_value(v):
    if isinstance(v, bool):
        return "?1" if v else "?0"
    if isinstance(v, (_Token, _Bytes)):
        return str(v) if isinstance(v, _Token) else f":{v}:"
    if isinstance(v, int):
        return str(v)
    return _quote(v)


def _serialize_params(params):
    return "".join(f";{k}" if v is True else f";{k}={_serialize_value(v)}" for k, v in params.items())


def _header(headers, name):
    for key, value in (headers or {}).items():
        if key.lower() == name:
            return value
    return None


class _MissingComponent(Exception):
    pass


def _serialize_id(c):
    return f"{_quote(c[0])};key={_quote(c[1])}" if isinstance(c, tuple) else _quote(c)


def _component(name, method, url, headers):
    if isinstance(name, tuple):  # "signature-agent";key="<k>": that dictionary member, serialized
        try:
            member = _Reader(_header(headers, "signature-agent") or "").dictionary().get(name[1])
        except _Malformed as error:
            raise _MissingComponent() from error
        if member is None or isinstance(member[0], list):
            raise _MissingComponent()
        return _serialize_value(member[0]) + _serialize_params(member[1])
    if name == "@method":
        return str(method).upper()
    if name == "@authority":
        host = url.netloc.lower()
        default = {"https": ":443", "http": ":80"}.get(url.scheme.lower())
        return host[: -len(default)] if default and host.endswith(default) else host
    if name == "@scheme":
        return url.scheme.lower()
    if name == "@path":
        return url.path or "/"
    if name == "@query":
        return "?" + url.query
    value = _header(headers, name)
    if value is None:
        raise _MissingComponent()
    return str(value).strip()


def _signature_base(method, url, headers, components, params):
    parsed = urlsplit(url)
    lines = [f"{_serialize_id(c)}: {_component(c, method, parsed, headers)}" for c in components]
    lines.append('"@signature-params": (' + " ".join(_serialize_id(c) for c in components) + ")" + _serialize_params(params))
    return "\n".join(lines)


def ed25519_thumbprint(jwk):
    """RFC 7638 thumbprint of an Ed25519 public JWK, the keyid Web Bot Auth uses."""
    if not isinstance(jwk, dict) or jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519" or not isinstance(jwk.get("x"), str):
        raise ValueError("expected an Ed25519 public JWK")
    canonical = json.dumps({"crv": "Ed25519", "kty": "OKP", "x": jwk["x"]}, separators=(",", ":"))
    return base64.urlsafe_b64encode(hashlib.sha256(canonical.encode("utf-8")).digest()).rstrip(b"=").decode("ascii")


def _refuse(reason):
    return {"ok": False, "reason": reason}


def _is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def verify_web_bot_auth(method, url, headers, directories, now=None, agents=None):  # pylint: disable=too-many-return-statements,too-many-branches
    """Verify a request's Web Bot Auth signature. Returns {"ok": True, "agent", "name", "vendor",
    "keyid", "label", "created", "expires", "nonce"} or {"ok": False, "reason"} with the reasons of
    the JavaScript reference."""
    now = int(time.time()) if now is None else now
    agents = KNOWN_AGENTS if agents is None else agents
    raw_input, raw_sigs = _header(headers, "signature-input"), _header(headers, "signature")
    if not raw_input or not raw_sigs:
        return _refuse("missing_headers")
    agent_item = agent_dict = None
    try:
        inputs = _Reader(raw_input).dictionary()
        signatures = _Reader(raw_sigs).dictionary()
        raw_agent = _header(headers, "signature-agent")
        if raw_agent is not None:
            try:
                agent_item = _Reader(raw_agent).item()[0]
            except _Malformed:
                agent_dict = _Reader(raw_agent).dictionary()
            if agent_dict is None and type(agent_item) is not str:  # pylint: disable=unidiomatic-typecheck
                raise _Malformed()
    except _Malformed:
        return _refuse("malformed")
    label = next((k for k, (_, p) in inputs.items() if p.get("tag") == WEB_BOT_AUTH_TAG and type(p.get("tag")) is str), None)  # pylint: disable=unidiomatic-typecheck
    if label is None:
        return _refuse("not_web_bot_auth")
    items, params = inputs[label]
    signature = signatures.get(label, (None, {}))[0]
    if not isinstance(items, list) or not isinstance(signature, _Bytes):
        return _refuse("malformed")
    components = []
    for name, p in items:
        if type(name) is not str or ((name not in _COMPONENTS) if name.startswith("@") else not _HEADER_NAME.match(name)):  # pylint: disable=unidiomatic-typecheck
            return _refuse("malformed")
        if not p:
            components.append(name)
        elif name == "signature-agent" and list(p) == ["key"] and type(p["key"]) is str:  # pylint: disable=unidiomatic-typecheck
            components.append((name, p["key"]))
        else:
            return _refuse("malformed")
    if len({_serialize_id(c) for c in components}) != len(components):
        return _refuse("malformed")
    alg = params.get("alg")
    if alg is not None and (type(alg) is not str or alg != "ed25519"):  # pylint: disable=unidiomatic-typecheck
        return _refuse("unsupported_alg")
    created, expires, keyid = params.get("created"), params.get("expires"), params.get("keyid")
    if not _is_int(created) or not _is_int(expires) or type(keyid) is not str:  # pylint: disable=unidiomatic-typecheck
        return _refuse("missing_param")
    if expires <= created or expires - created > WEB_BOT_AUTH_MAX_VALIDITY_S:
        return _refuse("validity_too_long")
    if now >= expires:
        return _refuse("expired")
    if created > now + WEB_BOT_AUTH_SKEW_S:
        return _refuse("not_yet_valid")
    # The agent is the Signature-Agent value the signature covers: the item, or the dictionary
    # member named by the first covered "signature-agent";key=.
    keyed = next((c for c in components if isinstance(c, tuple)), None)
    agent, uncovered = None, False
    if agent_item is not None:
        agent, uncovered = (agent_item, False) if "signature-agent" in components else (None, True)
    elif agent_dict is not None:
        member = agent_dict.get(keyed[1]) if keyed else None
        if member is not None and type(member[0]) is str:  # pylint: disable=unidiomatic-typecheck
            agent = member[0]
        else:
            uncovered = True
    if "@authority" not in components or uncovered:
        return _refuse("missing_component")
    if agent is None or agent not in agents:
        return _refuse("unknown_agent")
    jwk = None
    for candidate in ((directories or {}).get(agent) or {}).get("keys") or []:
        try:
            if ed25519_thumbprint(candidate) == keyid:
                jwk = candidate
                break
        except ValueError:
            continue
    if jwk is None:
        return _refuse("unknown_key")
    try:
        base = _signature_base(method, url, headers, components, params)
    except _MissingComponent:
        return _refuse("missing_component")
    try:
        x = base64.urlsafe_b64decode(jwk["x"] + "=" * (-len(jwk["x"]) % 4))
        Ed25519PublicKey.from_public_bytes(x).verify(base64.b64decode(str(signature)), base.encode("utf-8"))
    except (InvalidSignature, ValueError):
        return _refuse("bad_signature")
    nonce = params.get("nonce")
    info = agents[agent]
    return {"ok": True, "agent": agent, "name": info["name"], "vendor": info["vendor"], "keyid": keyid, "label": label,
            "created": created, "expires": expires, "nonce": nonce if type(nonce) is str else None}  # pylint: disable=unidiomatic-typecheck
