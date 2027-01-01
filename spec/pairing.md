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

### 1.1 On the same network, nothing to scan

`POST /api/v1/pairings` also returns `nearby_number`: four digits the new device shows under its code.
While a signed-in device shows its own code, its `…/status` answers `nearby`: the names of the new
devices showing a code on the same network (one IPv4 address, or one IPv6 /64). Its owner types the number
from the new device's screen, `…/claim { nearby_number }`, which does what claiming the code does, and
both screens go on showing that number. Approving is the same separate step.

- **The network decides only whom to list.** One address may be a cafe or a mobile carrier, so being listed
  lets nobody take the device: that needs the number, which only its own screen shows.
- **The new device learns nothing** about who else is there. It always shows a number, whether or not a
  signed-in device is near.
- **What strangers there can see:** a signed-in one sees the name a new device gives itself, such as "iPhone
  (Safari)", for the 2 minutes its code lasts. Never its code, number, address or account.
- **Guessing:** 10 wrong numbers in 15 minutes and only codes work on that network until they are over, on top
  of the 10 claims a minute any account may make.
- **Different networks** (mobile data, a VPN, iCloud Private Relay, one device on IPv6 and the other on
  IPv4): nothing is listed, and the code works as always. So too when 20 devices already wait there; then
  `nearby_number` is null.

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

### 2.1 The passkey may be on the new device

No browser says whether it holds a passkey. One that does not only offers a QR code or a security key, which helps
nobody who has neither. The approving page therefore says "your passkey" only where one has answered before (remembered
in that browser alone), and otherwise asks where it is: here, or on the other device.

For the second, `POST /api/v1/pairings/ask { code }` opens the confirmation that `POST /api/v1/session/reverify` opens, and
answers the same. Until it ends, the new device's `…/wait` also carries `confirm_url`, the signed link of the approval page.
The new device answers there with its passkey and the two-digit number that only the signed-in device shows, which its
owner types. That confirms the signed-in device, as an answer on the approval page does; it approves nothing. The
signed-in device polls `…/session/reverify`, and its owner then presses Approve.

When neither has it, the page lists the account's other gates, and what lets the new device in without this one: a
Google or GitHub sign-in, or a recovery code.

## 3. Threats

| Threat | What stops it |
|---|---|
| Someone photographs the code | A code is read once, within 2 minutes. If theirs is the new device's code, claiming it needs their own signed-in account: the owner's scan then fails, and the new screen names the device that read it and the end of the account id. If it is the owner's code, their device appears for approval under its own number, and the owner's new device is refused |
| A stranger sends "open this link to continue" (device-code phishing) | The link only asks; the page says to add only a device in front of you, warns when it asked from another network, and asks for the passkey. Codes die in 2 minutes |
| A link that puts your browser on a stranger's account | Opening a `join` link does nothing until its button is pressed, and the page says whose device showed it and that this browser will leave its present account |
| A stranger compares: they photograph a signed-in device's code, or send a link to theirs | They learn its name and the last four characters of its account id, as with a join, and the person who pressed learns theirs. Nothing is added: joining needs the approval above, and an invitation a press on the invited screen, which says to agree only to a device in front of you |
| Guessing a code | 40 bits for 2 minutes, behind the per-address limit on public calls. A hit gives a prompt on someone's screen, never access |
| The credential or ticket is copied | The credential works only with the new device's key, which never leaves it. The ticket only reads the result |
| A stranger on the same network takes the new device listed there | They need the number on its screen: 9,000 to guess from, 10 wrong tries per network in 15 minutes. If they hit, the new screen names their device and the end of their account id |
| A stranger's device is listed beside yours | You type the number on your own new device, which connects that one and no other |
| Code read twice, or approved twice | One object per code takes one reader and one decision. The issue is keyed by the pairing, so a retry does not make a second credential |
| Approving from another account | The pairing is bound to the account whose session claimed or offered it |
| The network used as proof | It never is. "Same network" is only shown, a different one only adds a warning, and a device listed because of it still needs its number |
| The new device is a stranger's, and is asked for the passkey | It gets a link that shows the request and the names of the account's gates, only after the owner said that the passkey is on that device. Answering needs the passkey itself and the number on the owner's screen |
| Unlocked computer, no passkey | Someone at it can add a device, as they can already use the account. The notice and the Devices page show it; add a passkey to prevent it |

Pairings are erased, network address included, 15 minutes after they were made, compared or read. The list
of a network is kept under a keyed hash of its address and erased 15 minutes after its last change.

## 4. A device that is in another account

A browser can be a device of several accounts, with a key of its own for each. Pairing adds the new account and
leaves the others signed in; the new key is kept only when the pairing is approved. If the browser was already
a device of that same account, the older key is revoked and replaced.

Moving is adding, and then leaving the account the browser was acting as: only once the pairing is approved is
that account's credential for this browser revoked and its key forgotten. Until then, and after a refusal, the
browser stays signed in as before. The old account keeps its data.

### 4.1 Two devices that are both signed in

A person who holds both cannot tell which account each is in, and so not which should read the other's code. Any
signed-in device may therefore read the code of another (`#join-…`, by camera, link or typing) with
`POST /api/v1/pairings/compare { code }`. Both devices then learn `same_account`, the other's name (`by`) and the last four
characters of its account id (`account_ending`), nothing more: each shows on its own screen, to the person who holds
both, what its account holds. Comparing adds nothing. A link only offers it; a press compares.

The one that read the code also gets `comparison`, and for 10 minutes the code is its alone. Its owner chooses there:

- **It joins the other account**, staying in its own or leaving it (above): `…/join { code, request, comparison }`.
- **The other device joins its account**: `…/invite { code, comparison }` makes a code of this account and hands it to the
  other device in its `…/status` (`invite`). That device joins with it only after a press on its own screen.

From there on it is §1: the same number on both screens, and approval (§2) by the device whose account was chosen.

### 4.2 When it is not possible

The pages say which of these it is, and what to do:

- **Same account:** there is nothing to change; a page that still refuses needs an account neither device is using.
- **Neither is in the account needed**, which a refusal (`account_mismatch`) names when a page is held to one: only a
  device in an account can let another in, so what is left is a third device, its Google or GitHub sign-in, or recovery.
- **The device is the only way into the account it is in:** it can join the other, not leave its own.
- **Codes of another origin**, such as staging, which has accounts of its own.

Accounts never merge: credentials and API keys are issued for one, and sites know a person by its id.

### 4.3 Moving

`/pair.html#move` starts a move from a browser that is signed in; the Devices page links to it. Before any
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
