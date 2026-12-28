/** What `dba help` prints: every command, its options and the files it keeps. */
export const HELP = `dba — device credentials from devicebasedauth.org

Usage: dba [--profile NAME] [--origin URL] <command> [options]

Enroll this machine:
  dba enroll --aud SITE[,SITE] (--action ACTION ... | --grant 'JSON' ...)
             [--name "My laptop"] [--kind cli] [--lifetime SECONDS] [--wait SECONDS]
             [--print-request] [--force] [--key-store auto|os|file|tpm]
      Makes a new P-256 key, asks for a credential and prints a link for the account owner to
      approve. Waits (default 15 minutes, up to 96 hours) and saves the credential. All --action values form one
      grant; each --grant adds one (or a JSON list). --print-request only prints the signed
      request (for agents and the MCP server); finish with \`dba import\`.
      The private key never leaves this machine. It is kept in the OS secret store when there
      is one (macOS Keychain; Secret Service via secret-tool on Linux; DPAPI on Windows) and the credential says
      key_protection "os-keychain"; else in a 0600 file, "software". --key-store os refuses to
      fall back to the file, file never tries the OS store (also DBA_KEY_STORE).
      --key-store tpm makes the key inside the TPM 2.0 (needs tpm2-tools and access to
      /dev/tpmrm0, or TPM2TOOLS_TCTI): it can never leave the TPM, which signs every request.
      dba also proves to the server that the key is in a genuine TPM (EK credential
      activation), so the credential says attestation "tpm" and satisfies grants that require
      hardware; key_protection "tpm". \`dba certificate\` cannot export a TPM key.
      On Windows, tpm makes the key through the Microsoft Platform Crypto Provider (no
      tools to install); such keys are not attested yet, so grants requiring hardware deny them.
      [--confirm-every HOURS [--confirm-by GATE-OR-KIND]… [--confirm-timeout MINUTES]
      [--confirm-on-timeout deny|allow]] proposes that one of the owner's gates (such as
      webauthn, a passkey) confirms the device that often, for a site that asks for it. The
      approval page shows it filled in; the owner decides.
      [--account acct_… | --site DOMAIN] lets only that account approve: the one named, or the
      one that owns a registered site. The approval page says which account it needs, and offers
      to switch when the browser is signed in to another. A profile that had an account before
      asks for that one again, also after \`dba revoke\`; --any-account lets any approve.
  dba enroll --resume [--wait SECONDS]
      Resume the saved enrollment with the same key and approval link after an interruption.
  dba enroll --token dbae_… [--aud …] [--action …] [--name …]
      Enroll with an enrollment token the owner created for a fleet: no approval link, the
      credential is issued at once. The token's audiences and grants apply unless you narrow
      them. Prefer DBA_ENROLLMENT_TOKEN=dbae_… over --token to keep it out of shell history.
  dba enroll --invitation inv_… [--name …] [--wait SECONDS]
      Enroll with an invitation an account made (POST /api/v1/invitations): the request asks for
      exactly what it offers, and only that account can approve the link.
  dba --profile NAME enroll --link-home PROFILE …
      Enroll this device in another account and say whose it is: uses PROFILE's key and shows
      its credential, so the account that issued it is named as the device's home. That account
      can then see, limit and end what this device holds from others.

Create an account, or get back into one (no password or sign-in provider):
  dba signup --accept-terms [--deposit 5] [--name …] [--no-recovery-codes] [--wait SECONDS]
      Makes a new key, prints a payment link (tally, on Stripe Checkout) for the first deposit ($5–$20 in the first
      week), and once it is paid saves a dashboard credential (dba:session) for the new account.
      Prints a recovery sheet (account id and ten one-time codes) unless --no-recovery-codes.
      Interrupted? \`dba signup --resume\`.
  dba recover --account acct_… --code XXXX-XXXX-XXXX
  dba recover --account acct_… [--via gate]       A passkey or another device approves.
  dba recover --email you@example.com             A link to the verified address, then 72 h.
      Puts this machine on the account with a new key after losing every device; for ten
      minutes that counts as a recent sign-in. A wait can be finished with --resume.

Use the credential:
  dba status | whoami [--online] [--json]   What this device may do, in plain English.
  dba headers METHOD URL                    Print Authorization and DPoP headers for one request.
  dba sign METHOD URL                       Print only the DPoP proof.
  dba statement --aud SITE [--payload FILE|-]
                                            Print a statement: the JSON object in FILE (or stdin)
                                            signed by this device's key for SITE, which checks it
                                            offline with verifyStatement (spec/credential.md §10).
  dba roles [list|show ROLE|delete ROLE]    Roles: named sets of devices that a grant or message can name
  dba roles create --name NAME [--max N] [--devices dk_…,…]
                                            Make one. It holds one device unless --max says more.
  dba roles add ROLE DEVICE [--wait SECONDS]
                                            Add a device (its key id, dk_…). Asks the owner to approve
                                            exactly that; refused when the role is full.
  dba roles remove ROLE DEVICE              Remove one at once; needs no approval.
  dba who-can [ACTION] [--device dk_…] [--json]
                                            Which devices can do what with this account's credentials.
  dba sign-in URL [--wait S] [--json]       Sign this device in, as itself, to a site that signs devices in.
                                            URL is where the site's sign-in button leads; prints the
                                            address to open to finish (spec/device-sign-in.md).
  dba peer listen [--port N] [--host ADDRESS] [--lan|--qr|--ble] [--once]
  dba peer connect URL|--lan|--qr|--ble     Two devices prove to each other which device they are. Say who
                                            the other must be (--peer device:dk_…,role:role_…) or what it
                                            must be allowed to do (--action ACTION [--res RESOURCE]);
                                            --audience SITE is the site its credential is for. Exits 0
                                            when accepted (spec/peers.md). --lan finds each other on the
                                            local network; --qr shows codes and reads scanned ones from
                                            stdin (zbarcam --raw | dba peer …); --ble uses Bluetooth
                                            (spec/local-channels.md). A listener also takes messages.
  dba message sign --act ACTION --to WHO [--res RESOURCE] [--via ADDRESS] [--body FILE|-] [--ttl S]
                                            Print a message: this device asking WHO (a site, device:dk_…
                                            or role:role_…) to do ACTION. It can be sent any way at all
                                            and is good for 10 minutes (spec/messages.md). With --via
                                            subetha.us/@you/topic, posting it there needs nothing else.
                                            --qr shows it as QR codes instead of printing it.
  dba message send [FILE|-] URL|--lan|--ble Hand a signed message to a nearby device that is listening.
  dba message verify [FILE|-] --audience SITE [--as NAME,…] [--json]
                                            Check one sent to SITE or, with --as, to those names.
  dba relay [--upstream ORIGIN] [--port N]  Run this machine as a relay (its credential needs relay egress):
                                            forward to ORIGIN adding a signed hop, and answer tunnel
                                            devices at /.well-known/dba-hop?ath=… (spec/relays.md).
  dba net test [--samples N] [--json]       The address and round trip devicebasedauth.org sees, and
                                            whether each grant's net.client rules pass from here.
  dba audiences plan FILE                   What apply would do for the site FILE describes, in production
                                            or staging, and the price. Changes nothing.
  dba audiences apply FILE [--wait S]       Register or change that site as far as this credential may; stops
                                            (exit 3) at the rest, such as a domain proof to publish. Resumable.
  dba audiences status FILE                 What is done for that site and what is left.
  dba audiences setup DOMAIN [--preview]    Register a site from the setup file it publishes, or show how
                                            it differs; --digest D applies the differences shown.
  dba audiences takeover [DOMAIN]           Take over a site you run that another account registered: prove
                                            the domain, wait 7 days while its owner may refuse, prove it
                                            again. No DOMAIN lists requests; --end refuses or withdraws one,
                                            --allow hands your site over at once.
  dba audiences delegate [DOMAIN]           Let another account of yours act for a site you own: name it with
                                            --account ACCOUNT; it runs --accept, and may act 7 days later.
                                            --end stops it at once. No DOMAIN lists them.
  dba location sample (--inside AREA | --away) Record what devicebasedauth.org sees here, labelled with where
                                            this device really is ([--tag vpn] [--device-at LAT,LON,ACC_M]);
  dba location receive [--wait SECONDS]      Take a phone's samples (from /tools/location.html) without moving a
                                            file: shows a link and QR code for the phone, which seals them to
                                            this run's key; adds them to the samples file (location_handoff).
  dba location report --checks FILE         then how often each check passes inside and falsely passes outside.
  dba address-lists [list|show ID|delete ID] The account's named address lists; create --name NAME and
                                            set ID replace ranges from --cidrs A,B or --file F.
  dba area-lists [list|show ID|delete ID]   Named area lists for where.lists; create --name NAME and set ID
                                            take --circles "LAT,LON,M; …" or --file F (JSON areas).
  dba hours-lists [list|show ID|delete ID]  Named hours lists for when.lists; create --name NAME and set ID
                                            take --tz ZONE --windows "mon-fri 09:00-17:00; …" or --file F.
                                            For all three, a device without a recent sign-in asks the owner
                                            to approve a set or delete, and waits ([--wait SECONDS]); a set
                                            that only removes areas or windows needs no approval.
  dba curl CURL-ARGS...                     Run curl (7.55+) with the headers added (from a private file, not argv).
                                            --dba-wait[=SECONDS] (anywhere among them): while the site
                                            answers 403 gate_pending, send the request again with a
                                            fresh proof until its gates decide (default 15 minutes, up to 96 hours; exits 1
                                            if they have not). Prints the final body; no -o, -i, -f.
                                            --dba-relay=URL: for grants with net.server.route, check the
                                            relays' response hops on a HEAD through this inline dba relay
                                            (upstream: the site), then send through it.
  dba token --aud SITE                      Print a 10-minute bearer token for SITE:
                                              curl -H "Authorization: Bearer $(dba token --aud hashbin.org)" ...
  dba certificate [--lifetime S] [--ca ID] Write an X.509 client certificate for this device's key
                                            (client.crt, client.key, ca.crt in the profile
                                            directory) for mTLS: curl --cert … --key …. Valid 1 hour
                                            by default, at most 24; 12 µ$. --ca: signed by one of the
                                            account's own CAs (ca.crt is then its chain).
  dba ca [list|show ID|delete ID]           The account's own certificate authorities: create --label L
                                            [--cn NAME] [--o ORG] [--audience SITE]... [--out F] makes
                                            one and writes its CSR; upload ID --file CHAIN.pem.
  dba renew [--rotate] [--if-due]           Renew the credential (--rotate: move to a new key;
                                            --if-due: only once 2/3 of its lifetime has passed,
                                            for a daily cron job on rarely used devices).
  dba revoke                                Revoke this device's credential and delete its files.
  dba workload token --policy wtp_…         In CI or a cloud job: exchange the job's own OIDC token
    [--source github|google|azure|env]      (GitHub Actions with id-token: write, Google/Azure
    [--lifetime SECONDS] [--print]          metadata/identity endpoints, or DBA_SUBJECT_TOKEN) for
                                            a short-lived credential under a trust policy; then dba
    [--bearer [--audience SITE]]            curl / token as usual. --bearer: five-minute bearer token
                                            for one site instead (bearer_allowed; nothing saved).
  dba workload policies [list|show POLICY]  Which CI jobs and cloud workloads may do that. add --file F
                                            (JSON: kind, name, match, aud, grants) and remove POLICY
                                            ask the owner from a device, and wait ([--wait SECONDS]).
  dba claude vault add --vault vlt_…       Connect a Claude Managed Agents vault: approve in the
    [--resource gateway|MCP-URL]            browser, then the tokens go into the vault as an
    [--scope "ACTIONS"] [--print]           mcp_oauth credential Anthropic refreshes (needs
                                            @anthropic-ai/sdk and your Anthropic login; --print
                                            writes the credential to stdout instead).
  dba agent-key [list] [--json]             Agent keys (dbag_…) for agents that call the gateway
  dba agent-key create --name NAME          (/mcp/all) or exchange for one site's token. create
    --action SITE:ACTION ... [--days N]     prints the key once on stdout (default 30 days, at most
    [--cap USD|none]                        90; --cap: monthly spend cap). Needs a dashboard device;
                                            if its sign-in is not recent, your gates are asked.
    [--website https://HOST ...]            The websites for hashbin:apps:register: where the apps
    [--shared-websites]                     the agent registers at hashbin.org may send people back.
                                            --shared-websites accepts ones other pages share, as
                                            every github.io address is.
  dba agent-key renew crd_… [--days N] [--cap USD|none]
  dba agent-key revoke crd_…                Revoking also ends every token the key was exchanged for.
  dba mcp [--site dba|hashbin|cronly|subetha|URL]
                                            Stdio MCP bridge for desktop hosts (Claude Desktop
                                            .mcpb, local agents): signs every JSON-RPC call to the
                                            site's /mcp endpoint with this device's key and DPoP
                                            proofs; private key stays in the OS keychain or TPM.
  dba openai usage [--month YYYY-MM]        Fetch OpenAI org Costs & Completions Usage locally with
    [--project proj_…] [--openai-only]      OPENAI_ADMIN_KEY (never sent to DBA) and print totals
    [--json]                                beside your DBA OpenAI link fees.
  dba openai login|status|logout            Sign in with ChatGPT plan tokens kept locally in the OS
  dba openai draft --kind grant|manifest    keychain (never sent to DBA; store:false + streaming) to
    "<description>"                         draft grants or app manifests locally.
  dba openai vault add --vault vault_…     Connect an OpenAI Agents API vault: approve in the
    [--resource gateway|MCP-URL]            browser, then OPENAI_API_KEY (never sent to DBA) stores
    [--scope "ACTIONS"] [--print]           an mcp_oauth credential OpenAI refreshes; prints the
                                            session's vault_ids and MCP tool.

Gates and confirmation:
  dba confirm [--wait SECONDS]              Ask this credential's gates to confirm it is still trusted
                                            (credentials issued with "confirm"). Waits (default 15 minutes, up to 96 hours),
                                            saves confirmation.jwt; 14 µ$. headers and curl send it as
                                            DBA-Confirmation and ask for a new one when it is due
                                            (DBA_AUTO_CONFIRM=0: never ask on their own).
  dba approvals [--watch] [--json]          Gate requests this device can answer as a dba-device gate,
                                            and group invites (ginv_…) from other accounts' group gates
                                            (its credential needs dba:approvals:answer). --watch keeps
                                            listing new ones every 5 s until Ctrl-C.
  dba approvals allow|deny REQUEST [--entry N] [--number NN]
                                            Answer one. Sign-ins hide their number: type the one shown
                                            where the sign-in waits with --number.
  dba approvals confirm REQUEST --method in_person|call_back
                                            Where someone chose you to confirm that it is really them:
                                            say, signed by this device, that you met them or called them
                                            on a number you already had, and heard the four words. If not:
                                            dba approvals deny REQUEST --reason not_them|wrong.
  dba keys [list] [--json]                  The account's API keys (dba:keys:read). Most jobs need none:
                                            this device's own credential does them.
  dba keys create --name TEXT --scopes a,b [--aud SITE] [--out FILE] [--wait SECONDS]
                                            Ask the owner for a key (dba:keys:write) and keep its secret in
                                            the OS secret store, or in a new private FILE, checked whole.
                                            --aud limits it to one of your sites (repeat for more): such a
                                            key can hold only the authorize and events:issue scopes.
  dba keys create --name TEXT --scopes a,b [--aud SITE] [--wait SECONDS] -- COMMAND ARGS
                                            Give the secret to COMMAND instead, exactly, on its standard
                                            input and nowhere else, once the owner approves:
                                            dba keys create --name CI --scopes authorize -- gh secret set
                                            DBA_API_KEY. When COMMAND fails, the key is revoked.
  dba keys collect CHANGE [--out FILE | -- COMMAND ARGS]
                                            Finish a create that stopped waiting. A secret is given once.
  dba keys secret KEY                       Print a secret kept in the OS secret store.
  dba keys forget KEY                       Remove this computer's copy of a secret; the key still works.
  dba keys revoke KEY                       Stop a key at once; needs no approval.
  dba enrollment-tokens [list] [--json]     The account's enrollment tokens (dba:credentials:issue).
  dba enrollment-tokens create --aud SITE (--action A… | --grant JSON) [--name TEXT]
      [--lifetime SECONDS] [--max-uses N] [--days N] [--out FILE] [--wait SECONDS]
                                            Ask the owner for a token that lets up to N machines (1)
                                            enroll for SITE within N days (7) without approval, and
                                            keep its secret like a key's. Then, on each machine:
                                            dba enrollment-tokens secret TOKEN | ssh HOST
                                            'DBA_ENROLLMENT_TOKEN=$(cat) dba enroll --name build-1'
                                            Or give it to a command: … create … -- COMMAND ARGS, as keys do.
  dba enrollment-tokens collect CHANGE [--out FILE | -- COMMAND ARGS]   Finish a create that stopped waiting.
  dba enrollment-tokens secret TOKEN        Print a token kept in the OS secret store, to pipe on.
  dba enrollment-tokens forget TOKEN        Remove this computer's copy of a token; it still works.
  dba enrollment-tokens revoke TOKEN        Stop a token at once; devices it enrolled keep theirs.
  dba changes request KIND --params JSON [--wait SECONDS]
                                            Ask the account owner to approve one change this credential
                                            may not make alone, and wait: account_events_on, gate_add or
                                            gate_remove. Exits 1 when it is denied, 3 while it waits.
  dba changes [show ID] [--wait SECONDS] [--json]
                                            What this credential asked for, or one change (and wait for it).
  dba gates [--json]                        The account's gates (DBA_API_KEY with gates:read, or this
                                            device with dba:gates:read).
  dba gates show GATE                       One gate, and the credentials and sign-in gates that name it.
  dba gates add --kind dba-device --label TEXT --device dev_…
  dba gates add --kind webhook --label TEXT --url https://… --public-jwk JSON
                 [--purpose address]        (address: it answers address checks, not approvals)
  dba gates add --kind passkey --label TEXT [--wait SECONDS]
                                            The owner approves it in the dashboard, and registers the
                                            passkey or security key in that browser.
  dba gates test GATE                       Send a webhook gate a signed test message (9 µ$).
  dba gates remove GATE [--wait SECONDS]    Remove one; see what names it first with show. Adding and
                                            removing need gates:write. DBA_API_KEY makes the change at
                                            once; a device asks the owner to approve it and waits (each
                                            request costs the change_request price). TOTP, Duo and Okta
                                            Verify are set up on the dashboard's Gates page.

The account:
  dba balances [--json] [--fresh]   Joined balances (joined:read).
  dba balances share SITE… [--wait SECONDS]   Share exactly these sites' balances; a device asks the
                                              owner to approve it, and waits (joined:write).
  dba balances alert [SITE=MICRODOLLARS…]     Alert the owner when a shared balance falls below this
                                              (joined:write). Replaces every alert; none turns them off.
  dba balances stop                           Stop sharing on every site (joined:write).
  dba site-events [--json]          Which linked sites publish which events to your subetha topic,
                                    and every type each can send (joined:write).
  dba site-events share SITE=TYPE[,TYPE…]… --topic TOPIC --budget DOLLARS [--wait SECONDS]
      Let these sites publish these events to one subetha topic (@me/alerts), paid from your
      subetha balance up to --budget a month. It replaces what is on now; a device asks the owner
      to approve exactly this, and waits. Each site and subetha.us must share their balances.
  dba site-events stop                        Stop every site at once (joined:write).
  dba list [--status active|expired|revoked] [--audience SITE] [--device ID] [--all] [--json]
      Every credential on the account, 50 at a time (--all: every page). Uses DBA_API_KEY (an
      API key with credentials:read) when set, else this device's credential, which then needs
      dba:credentials:read. Each page is a metered read (9 µ$).

Any credential:
  dba inspect CREDENTIAL|- [--json]         Decode it and ask the server about its signature and revocation.
  dba import CREDENTIAL|-                   Save a credential issued for this profile's key.
  dba enhance-check [--strict] [--json] FILE...
                                            Scan local HTML/JS files for embedded vendor keys (error) and
                                            Claude/ChatGPT/AI Studio runtime calls to port before publishing.

  dba report                                Report a problem to the people who run the server. It prints
                                            exactly what would be sent and asks first.

Renewal:
  headers, sign, curl, token, certificate and status --online renew the credential first once two thirds of
  its lifetime has passed (25 µ$ from the account's balance). If renewal fails they warn and use
  the current credential, which is still valid. Turn this off with --no-renew or DBA_AUTO_RENEW=0.

Options:
  --profile NAME   Keep several devices apart (default "default").
  --no-renew       Never renew automatically.
  --origin URL     Server (default $DBA_ORIGIN, then the origin used at enrollment,
                   then https://devicebasedauth.org).

Files: $DBA_HOME/<profile>/ (default ~/.config/dba/<profile>/): key.json, credential.jwt, config.json.
A key in the OS secret store is listed there under service org.devicebasedauth.dba.
`;
