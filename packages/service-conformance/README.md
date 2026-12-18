# Service conformance suite

Black-box checks that a devicebasedauth.org service, this one or another implementation, does
what `frontend/openapi.json`, `spec/conventions.md`, `spec/credential.md` and `spec/frame.md` say.
What it checks, the setup adapter an implementation provides, and how to run it are in
[`spec/service-conformance.md`](../../spec/service-conformance.md).

```bash
node packages/service-conformance/src/cli.js --origin http://localhost:8787 --browser
```

- `src/index.js`: `runConformance()` and the case list (`CASES`)
- `src/rest/`: discovery, errors and access, device credentials, money and lists
- `src/frame/`: how the frame is served (HTTP) and its protocol (Playwright)
- `src/adapters/local-dev.js`: owner sessions and money for a service in local mode
