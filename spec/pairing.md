# Pairing: adding a device by pointing it at one you have

Status: in effect. Server: `src/api/pairing.js`; pages: `/pair.html`, the dashboard's Devices page and
every sign-in panel.

A person with a signed-in device puts another browser on the same account by letting one read the
other's screen. No account id, email address, password or Google/GitHub sign-in is involved. The new
browser ends with what enrolling "this browser as a device for the dashboard" gives: a key that
cannot leave it and a credential for `devicebasedauth.org` with `dba:session`.

## 1. The two directions

Either screen may show the code and either camera may read it, because which device has a usable
camera, and which page can open it, differs. The code is 8 characters (40 random bits), shown as a
QR code of a link and as text to type.

| | Shows | Reads | Link |
|---|---|---|---|
| **New shows** | the new device: `POST /api/v1/pairings { request }` | a signed-in one: `…/claim { code }` | `/pair.html#add-XXXX-XXXX` |
| **Yours shows** | a signed-in device: `POST /api/v1/pairings/offer` | the new one: `…/join { code, request }` | `/pair.html#join-XXXX-XXXX` |

`request` is the `dba-enroll+jwt` of every enrollment, signed by the new device's key. Its `aud` and
`grants` are ignored: pairing only ever makes a dashboard device. With `requested_account` it joins that
account or none: a signed-in device of another is refused (`409 account_mismatch`, with the last four
characters of that account's id as `account_ending`) before the code is spent. After either call the two devices
are tied together and the rest is the same:

1. The new device polls `…/wait { ticket }`, with the ticket only it was given.
2. The signed-in device reads `…/status { code }`: the new device's name, whether both asked from the
   same network, a two-digit number that both screens show, and whether it must confirm first.
3. Its owner confirms (§2) and calls `…/approve { code, device_name? }`, or `…/deny { code }`. The page
   suggests the new device's own name, numbered when a device in use on the account already has it.
4. The new device's next poll carries its credential.

An installed web app on an iPhone has storage of its own, and the Camera app opens links in Safari
instead. So the installed app either shows its code to the other device or reads one with the camera
inside its own page. A page that cannot use a camera still has the code to type.

## 2. Who may approve

Only a dashboard session of the account. If the account has a passkey or another gate that can confirm
this browser, it needs a confirmation from the last 10 minutes, as every change to the account does.
If it has none, pressing Approve is enough (owner decision 2026-12-22): there is nothing to ask, and
a session can already do what the new device will be able to. Pairing is free, so an empty balance
never keeps someone out, and an account may add 10 devices an hour this way. The new device does not
count as recently confirmed, and the account's browsers get the notice every new credential sends.

## 3. Threats

| Threat | What stops it |
|---|---|
| Someone photographs the code | A code is read once, within 2 minutes. If theirs is the new device's code, claiming it needs their own signed-in account: the owner's scan then fails, and the new screen names the device that read it and the end of the account id. If it is the owner's code, their device appears for approval under its own number, and the owner's new device is refused |
| A stranger sends "open this link to continue" (device-code phishing) | The link only asks; the page says to add only a device in front of you, warns when it asked from another network, and asks for the passkey. Codes die in 2 minutes |
| A link that puts your browser on a stranger's account | Opening a `join` link does nothing until its button is pressed, and the page says whose device showed it and that this browser will leave its present account |
| Guessing a code | 40 bits for 2 minutes, behind the per-address limit on public calls. A hit gives a prompt on someone's screen, never access |
| The credential or ticket is copied | The credential works only with the new device's key, which never leaves it. The ticket only reads the result |
| Code read twice, or approved twice | One object per code takes one reader and one decision. The issue is keyed by the pairing, so a retry does not make a second credential |
| Approving from another account | The pairing is bound to the account whose session claimed or offered it |
| The network used as proof | It never is. "Same network" is only shown, and a different one only adds a warning |
| Unlocked computer, no passkey | Someone at it can add a device, as they can already use the account. The notice and the Devices page show it; add a passkey to prevent it |

Pairings are kept for 15 minutes, then erased, network address included.

## 4. A device that is in another account

The new key is made beside the old one and replaces it only when the pairing is approved. Until then,
and after a refusal, the browser stays signed in as before. Afterwards the old account keeps its
data, and its credential for this browser is revoked with the old key before that is forgotten.

`/pair.html#move` starts this from a browser that is signed in; the Devices page links to it. Before any
code is shown or read, the page says which account the browser leaves, its balance and what else opens it
(`other_ways_in` of `GET /api/v1/account/recovery`, which leaves out the device asking). A browser that is
a device and the only way into its account is not moved until that account has another way in, or its owner
has accepted having none.

A Google or GitHub sign-in may still be open underneath, and would take over again when the device is
revoked, so it is ended after the move. If it does not open the new account, the page first offers to link it
(`POST /api/v1/account/clerk-link`, with every check that has): the new account must confirm it is its owner,
with its passkey here or else on the Account page, and a sign-in that has an account of its own moves only
once the person has seen what stays there.

## 5. From a site's sign-in

`/authorize.html` offers pairing in both cases: on its sign-in panel when the browser is in no
account, and as "Not this account?" when it is in one. Either way the person comes back to the site
they started from. A site can open the choice at once by adding OpenID Connect's
`prompt=select_account` to its authorization URL, for a person who says they already have an account.
