# @devicebasedauth/cli

`dba`: enroll a machine with [devicebasedauth.org](https://devicebasedauth.org), then use its
device-bound credential from the command line. The private key is made on this machine and never
leaves it: it is kept in the OS secret store where there is one (macOS Keychain, Secret Service on
Linux, DPAPI on Windows), in a TPM 2.0 with `--key-store tpm`, or else in a `0600` file.

```sh
npm install -g @devicebasedauth/cli     # Node 22+
```

```sh
dba enroll --aud hashbin.org --action hashbin:content:write --name "My laptop"
# prints a link for the account owner to approve, then saves the credential
dba status                                  # (or whoami) what this device may do, in plain English
dba curl -sS https://hashbin.org/api/...    # curl with Authorization and DPoP headers added
dba headers POST https://hashbin.org/api/content   # or `dba sign` for the DPoP proof alone
dba token --aud hashbin.org                 # a 10-minute bearer token for plain curl
dba message sign --act portal:login:request --to role:role_… --res device:dk_…   # a request any channel may carry
dba statement --aud notjustme.us --payload approval.json   # sign a statement for the site to keep
dba revoke
```

When you have several accounts, `dba enroll --account acct_…` lets only that one approve, and
`--site example.com` the one that owns that registered site. The approval page names the account it
needs and keeps the request while you switch to it. A profile remembers the account it used, also
after `dba revoke`, and the next `dba enroll` lets only that one approve; `--any-account` lets another.
A credential from any account but the one asked for is refused and not saved.

Enrollment and confirmation waits default to 15 minutes. Choose a server approval window and
CLI wait of up to 96 hours with `--wait 345600` on `enroll` or `confirm`. Agent launch work uses
that explicit 96-hour preference to survive interruptions. A confirmation's signed
validity and any automatic-allow deadline still follow the owner's policy. Credential lifetimes
are separate; the server's default is 30 days.

An interrupted enrollment keeps its key and private polling state. Run
`dba --profile NAME enroll --resume` to collect the same approval. The pending file is mode 0600
and contains a polling token; keep it private. A normal enrollment refuses to replace that key
while a request is pending. `--force` deliberately replaces it.

Other commands: `signup` and `recover` (an account with no password or sign-in provider),
`renew`, `certificate` (an X.509 client certificate for mTLS), `confirm`, `approvals`, `changes`, `roles`, `who-can`, `peer`, `sign-in`, `keys` and `gates`
(gates and periodic confirmation), `list`, `inspect` and `import`. `dba --help` describes each.

To register or change your own site, describe it in a file and run `dba audiences plan FILE`, then
`dba audiences apply FILE`; `dba audiences setup DOMAIN` uses the setup file the site publishes. An
enrolled device is enough, with no API key: see
[Register your site](https://devicebasedauth.org/docs/site-setup.html).

When something does need an API key, `dba keys create --name CI --scopes authorize --aud example.com -- COMMAND ARGS`
asks the owner for one and gives its secret straight to a command, such as `gh secret set
DBA_API_KEY`: exactly, with no line end, on standard input and nowhere else. dba checks that the
command exists before it asks. If the command then fails, or cannot be started, dba revokes the key
and exits 1, since nothing is known to hold the secret. When the owner takes longer than `--wait`,
`dba keys collect CHANGE -- COMMAND ARGS` finishes the job. Without a command the secret is kept in
the OS secret store or `--out FILE`; `dba keys forget KEY` removes this computer's copy and leaves
the key working. `--aud` limits the key to one of your sites; without it, the key works for all of
them. `dba enrollment-tokens` takes a command the same way.

In CI and cloud jobs, `dba workload token --policy wtp_…` needs no stored secret: it exchanges the
job's own OIDC token (GitHub Actions with `permissions: id-token: write`, a Google Cloud metadata
server with `--source google`, or `DBA_SUBJECT_TOKEN`) for a short-lived credential bound to a key
made in the job, under a trust policy the account owner created or approved
(`dba workload policies add --file policy.json` asks for one). Later steps use `dba curl` and `dba token` as on any device.
For a step that only runs `curl`, a policy with `bearer_allowed: true` also answers
`dba workload token --policy wtp_… --bearer [--audience SITE]`, which prints a five-minute bearer
token for one site and saves nothing.

For agents that can only send a header (Codex cloud, AppSheet, a backend), `dba agent-key create
--name NAME --action hashbin:content:write [--days 30] [--cap 5]` prints a `dbag_…` agent key once
on stdout; `dba agent-key list`, `renew crd_…` and `revoke crd_…` manage them. Creating one needs a
dashboard device with a recent sign-in; when it is not recent, dba asks your gates and waits. To let
an agent register apps at hashbin.org, give it `--action hashbin:apps:register` with each website they may
use (`--website https://you.example`); add `--shared-websites` for an address other pages share, such as a
`github.io` one.

For a Claude Managed Agents session, `dba claude vault add --vault vlt_… [--resource
gateway|MCP-URL] [--scope "hashbin:balance:read cronly:read"]` connects a vault to the gateway
(`/mcp/all`, the default) or one site's MCP server: it registers a public client named after the
vault, opens DBA's consent page, receives the code on `127.0.0.1`, and stores the tokens in the
vault as an `mcp_oauth` credential (with DBA's token endpoint, the client, `resource` and scope)
that Anthropic refreshes from then on. Storing uses the Anthropic SDK (an optional dependency) with
your own `ant auth login` profile or `ANTHROPIC_API_KEY`, never sent to DBA; `--print` writes the
credential to stdout instead. Each vault is its own connector record on the Credentials page,
revoked alone. Attach the vault with `vault_ids` and list the same URL in the agent's `mcp_servers`.

Profiles live in `$DBA_HOME/<profile>/` (default `$XDG_CONFIG_HOME/dba/<profile>/`, else
`~/.config/dba/<profile>/`); `--profile NAME` keeps several devices apart and `--origin URL` (or `DBA_ORIGIN`) picks the server.
`headers`, `sign`, `curl`, `token`, `certificate` and `status --online` renew the credential once
two thirds of its lifetime has passed (`--no-renew` or `DBA_AUTO_RENEW=0` turns that off). Other
environment variables: `DBA_KEY_STORE` (default for `--key-store`), `DBA_ENROLLMENT_TOKEN` (in
place of `enroll --token`), `DBA_API_KEY` (an API key for `list` and `gates` instead of the
device's credential) and `DBA_AUTO_CONFIRM=0` (`headers` and `curl` never ask for a confirmation
on their own). Runnable
examples, executed in CI: [`docs/samples/enroll-and-call.sh`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/enroll-and-call.sh),
[`signup-and-recover.sh`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/signup-and-recover.sh),
[`approve-from-cli.sh`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/approve-from-cli.sh),
[`os-keychain.sh`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/os-keychain.sh)
and [`tpm/dba-cli.sh`](https://github.com/curtcox/device-based-auth/blob/main/docs/samples/tpm/dba-cli.sh).
