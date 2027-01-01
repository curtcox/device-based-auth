# Checks on a real iPhone and Mac

For the owner: `^pair-real` (checks 1 to 6), `^md-real-devices` (checks 5 to 9) and `^ra-real` (check 10). The automated
tests cover these paths in Chromium and in WebKit at phone size, with stand-ins for Google, GitHub,
the camera and the passkey. What only real devices can show: the camera, the Home Screen app's
separate storage, passkeys syncing through iCloud, and real Google and GitHub sign-ins.

Stop at the first thing that differs from **Expect**, note the check's number and what the screen
said, and go on with the next check. A screenshot helps, but keep recovery codes out of it.

## Before you start

- The **Mac** is signed in to the account you want to keep, at <https://devicebasedauth.org/app.html>.
  Write down the last characters of the id on its **Account** page: every check must end in that
  account. "The right account" below means this one.
- On that Account page, **Getting back in** lists a passkey. If it does not, add one first: **Gates**,
  then **Register security key**, and save it in iCloud Keychain. If the page says the passkey starts
  after 72 hours, do the checks that need it (1, 8) after that.
- Both devices use the same Apple Account with iCloud Keychain on, and the same Wi-Fi.
- Adding and moving devices is free. Check 7 makes a command line credential at the usual issue price.

"Sign out on the iPhone" means the button at the top of its dashboard, **Sign out (revokes this
browser)**, or **Sign out** if it came in with Google or GitHub. The next check then starts from a browser
that is not signed in.

## 1. Move the iPhone out of a second account

Do this first if the iPhone is still in the account it opened by mistake: it is the real case, and
the later checks sign the phone out. If it is not, make one: in Safari on the iPhone sign in with a Google
or GitHub sign-in that does not open the right account, and choose **Create a new account** (free).

1. iPhone, Safari: open <https://devicebasedauth.org/pair.html#move>.
   **Expect:** it names the account the phone is in, its balance and what else opens it, and shows a
   code. If it says **This browser is the only way into the account it is in**, it must show no code; follow what it says first.
2. Mac: **Devices**, **Add a device**, and type the iPhone's 8 characters under **Or type the code from
   the other screen**.
   **Expect:** the same number on both screens.
3. Mac: approve with the passkey.
   **Expect:** within a few seconds the iPhone asks **Bring its sign-in too?** and names the Google or
   GitHub sign-in. It asks this only if that sign-in does not open the right account yet.
4. iPhone: **Let it open this account**. Confirm with the passkey if asked.
   **Expect:** if the second account was used, you first see what stays in it, and **Move the sign-in
   here**. If the page says it needs to know it is you, or that the sign-in is the only way into the
   other account, that is also a correct answer: note which one, and press **Go on**.
5. **Expect at the end:** "This browser is on your account now", the account it left, and the right
   account on the iPhone's Account page.
6. If the sign-in moved: sign out on the iPhone, then sign in with that same Google or GitHub sign-in.
   **Expect:** the right account.

## 2. The Mac shows the code, the iPhone's Camera app reads it

1. Sign out on the iPhone. Mac: **Devices**, **Add a device**.
2. iPhone: open the **Camera** app, point it at the Mac, and tap the link.
   **Expect:** Safari opens and asks before doing anything: **Add this browser to that account**.
3. Press it, compare the numbers, and approve on the Mac.
   **Expect:** the Mac says **Added**, the iPhone is signed in to the right account, and the Mac said
   both devices are on the same network.

4. Once more with the iPhone signed in to another account (as in check 1). At the link, press **Compare the two
   accounts**.
   **Expect:** both screens name both accounts, and the iPhone offers to use either on both. Press **Use this account
   on the other device**, then **Stop** or close the page on the Mac: neither account gained a device.
5. With a passkey that is not on the iPhone (made in Chrome's own profile on the Mac, say), and the iPhone signed in to that
   account: let it read the code of a Mac browser that is not signed in, and press **The passkey is on the other device**.
   **Expect:** the Mac asks for the passkey and the number the iPhone shows; then **Approve** works on the iPhone. Pressing
   **Approve with a passkey on this device** instead shows iOS's sheet with no passkey in it; closing it says so.

## 3. The iPhone shows the code, with the Mac's camera covered

1. Sign out on the iPhone. Open <https://devicebasedauth.org/app.html> there and press **Use a device you
   already have**.
2. Cover the Mac's camera. Mac: **Add a device**, then **Scan the other screen instead**.
   **Expect:** the picture is dark, nothing breaks, and **Stop the camera** brings back the box for typing.
3. Type the 8 characters, compare the numbers and approve.
   **Expect:** the iPhone is signed in to the right account.
4. Do it once more with the camera uncovered, scanning instead of typing, in Safari and in Chrome.
   **Expect:** Safari asks for the camera and reads the code too.

5. Sign out on the iPhone and once more **Use a device you already have**, with both on the same Wi-Fi. Mac:
   **Add a device**.
   **Expect:** within a few seconds the Mac shows **Waiting on this network** with "iPhone (Safari)". Type the
   4 digits from the iPhone, press **Connect it** and approve. If nothing is listed, note whether iCloud Private
   Relay or a VPN is on: they hide that both are on one network, and then only the code works.

## 4. The iPhone lets the Mac in

1. Mac: open a private Safari window at <https://devicebasedauth.org/app.html> and press **Use a device you
   already have**.
2. iPhone (signed in, from check 3): **Devices**, **Add a device**, **Scan the other screen instead**, and
   point it at the Mac.
   **Expect:** the camera works inside the page. Approve with the passkey on the iPhone, and the private
   window is in the right account.
3. Sign out in the private window, so that it does not stay in your list of devices.

## 5. The Home Screen app

An app on the Home Screen has its own storage, so it is a separate device from Safari.

1. iPhone, Safari: open <https://devicebasedauth.org/app.html>, **Share**, **Add to Home Screen**. If
   there is a switch **Open as Web App**, leave it on. Open the new icon.
   **Expect:** it is not signed in, although Safari is.
2. In the app: **Use a device you already have**. Mac: type the code.
   **Expect:** the Mac calls it "iPhone (installed app)", the app is signed in to the right account, and Safari still is too.
3. Sign out in the app. Then the other way round: Mac shows a code, and in the app press **Use a device
   you already have**, **Scan the other screen instead**.
   **Expect:** the camera works inside the app.
4. Close the app fully and open it again. **Expect:** still signed in.
5. Sign out in the app and press **Sign in with Google or GitHub**.
   **Expect:** you come back to the app, not to Safari, signed in to the account that sign-in opens. This
   is the step most likely to go wrong, as the sign-in leaves the page.

## 6. Signing in to a site from a phone that is not signed in

1. Sign out on the iPhone in Safari. Open <https://subetha.us/console/>, sign out there too if needed, and
   press **Sign in with devicebasedauth.org**.
2. Press **Use a device you already have**, and add the phone from the Mac.
   **Expect:** you come back to the page about signing in to the site by yourself. It shows the right
   account, and after you press **Sign in to subetha.us** you are in the site.
3. If SubEtha is on your Home Screen, do the same in that app with **Yes, use my other device**.
   **Expect:** you come back to the app, not to Safari, with the same SubEtha account as on the Mac.

## 7. Safari, Chrome and the command line side by side on the Mac

1. Sign in Safari and Chrome on the Mac to the right account, using **Use a device you already have** in
   the one that is not in it yet. **Expect:** **Devices** lists both, with names that tell them apart.
2. In a terminal, with a profile of its own so that nothing you use is touched:

   ```bash
   npx @devicebasedauth/cli --profile device-check enroll --aud cronly.org --action cronly:read --name "Mac terminal"
   ```

   Open the link it prints and approve it. **Expect:** the approval page shows the right account.

   ```bash
   npx @devicebasedauth/cli --profile device-check status --online
   ```

   **Expect:** "The server accepts this credential", with the right account.
3. In Chrome sign out. **Expect:** Safari, the iPhone and the terminal still work. Run the last command again.
4. Revoke the terminal's device under **Devices**, wait a minute and run it again. **Expect:** it is refused.

## 8. A passkey made on one device and used on the other

1. Sign out on the iPhone. Open <https://devicebasedauth.org/recover.html> and use **With a passkey or
   another device**, with the account id from the Mac.
2. Press **Approve with a passkey or security key**, type the number, and use the passkey made on the Mac.
   **Expect:** Face ID, then the iPhone is signed in to the right account. It is listed as "recovered" with
   today's date.
3. The other way round, if you like: a passkey made on the iPhone, used in a private window on the Mac.

## 9. Losing one device

1. Mac: under **Devices**, revoke the iPhone's Safari. Reload the page on the iPhone.
   **Expect:** it says the credential was revoked and offers **Sign in again**. It must not be in any
   account, and above all not back in the second one from check 1.
2. The Mac and the Home Screen app, if it is signed in, still work.
3. Add the iPhone again as in check 2. **Expect:** it works at once.

## 10. Two accounts in one browser

Needs a second account, called B here: one from check 1, or a new one (free) made with a Google or GitHub
sign-in that does not open the right account. Use Chrome on the Mac, signed in to the right account as its device.

1. In a terminal, ask for a credential from account B, whose id is on its Account page (use B's id for `ACCOUNT_B`):

   ```bash
   npx @devicebasedauth/cli --profile device-check-b enroll --account ACCOUNT_B --aud cronly.org --action cronly:read --name "Mac terminal B"
   ```

   Open the link it prints in Chrome. **Expect:** the page says that only account B can approve it, and that the right
   account stays signed in. There is no **Approve** button.
2. Press **Sign in with Google or GitHub** and pick the sign-in of the *right* account, if it has one, or any that
   does not open B. **Expect:** "That is a different account" or "no account", still no **Approve**, and nothing new
   in either account.
3. Sign in with B's sign-in. **Expect:** you come back to the same request, now with **Approve**. Approve it.
4. Open <https://devicebasedauth.org/app.html> in the same tab. **Expect:** B's dashboard, with **2 accounts are signed
   in here** at the top. Open that and press **Use** beside the right account. **Expect:** its dashboard, with no signing in.
5. Open a second tab, and use B in it. Reload both tabs. **Expect:** each keeps its own account.
6. In that list press **Sign out** beside B. **Expect:** it asks first; then the right account is still signed in, its
   **Devices** page still lists Chrome, and the other tab asks you to sign in to B.
7. On the iPhone in Safari, repeat steps 1, 3 and 4 with a new request, which you open there. Signing in
   leaves the page on a phone. **Expect:** it comes back to the request, as B.

## Afterwards

- Under **Devices**, revoke what these checks left: private windows, the terminal, extra copies.
- Remove the terminal's local files:

  ```bash
  npx @devicebasedauth/cli --profile device-check revoke
  ```

  ```bash
  npx @devicebasedauth/cli --profile device-check-b revoke
  ```

- Tick the tasks when their checks pass, or tell Claude the number of the check that did not and what
  the screen said:

  ```bash
  npx tasklines done pair-real --note "Checks 1-6 of docs/ops/device-checks.md passed"
  ```

  ```bash
  npx tasklines done md-real-devices --note "Checks 5-9 of docs/ops/device-checks.md passed"
  ```

  ```bash
  npx tasklines done ra-real --note "Check 10 of docs/ops/device-checks.md passed"
  ```
