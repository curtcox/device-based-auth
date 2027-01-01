# Make every page work well on a phone

Status: **part 1 is built (2027-01-01); the rest is planned.** Written to be picked up cold. Tasks: `^phone-layout` and its
parts in [TASKS.md](../TASKS.md). Owner request 2027-01-01: "Audit the site for layout and usability issues
when used on phones. Make a plan to consistently address any issues found site wide."

## 1. How it was audited

- **Every browser test, with a probe in it.** The browser tests already put pages in their real states with
  real data. In a throwaway clone, `expectHelp()` and the end of each test also measured the page at 390 and
  320 px wide and took a picture: 888 page states. All 283 tests still passed.
- **All 141 static pages** (docs included) in Chromium at 390, 320 and 844 (landscape), and in WebKit at 390.
- **A dashboard with devices, keys, gates and lists** at 390 × 664, which is what Safari leaves of an iPhone
  screen, before and after a prototype of the fixes in section 4.

Not covered: a real phone, text enlarged in the phone's settings, the Google, GitHub and Stripe pages, the MCP
app cards (`src/services/mcp-apps.js`) and the docs runner's own site. The embeddable frame was only read: its
buttons are already 44 px high.

## 2. What is wrong

Ordered by how much it gets in the way.

| # | Problem | Where | Measured |
|---|---|---|---|
| 1 | **The dashboard opens on its menu, not on the page.** The account box and 19 to 21 menu buttons come first, so tapping a menu item seems to do nothing | Every dashboard page | The heading starts at 610 px of 664; further down with a notice or an open "What is this?" |
| 2 | **Tables break words and numbers in the middle**: "$0.00 / 0111", "1/1/2 / 027", "q/u/er/y". A long change request becomes a column many screens tall | Lists on the dashboard, prices, docs tables | 441 broken words on 32 of 141 static pages; 43 on Roles alone |
| 3 | **Buttons of a row are off screen**, with nothing to show that the table scrolls | Devices, Enrollment tokens, API keys, OAuth clients, Roles | "Revoke device" is cut off at 390 px |
| 4 | **The page itself scrolls sideways** | 4 docs pages at 390 px; 14 static pages at 320 px, among them `/`, pricing, consent (`authorize.html`), builder and playground; Audiences and a credential's page at 320 px | By 23 to 158 px at 390 |
| 5 | **The decision is far down.** Intro, key thumbprint and raw facts come before it | `approve.html`, `authorize.html` | Approve and Deny at 2330 px of a plain request: 3.5 screens |
| 6 | **Small targets** | Everywhere | 48 of the 52 controls on Credentials are under 44 px; small buttons, such as Revoke, are 26 px high, checkboxes 13 px |
| 7 | **iPhones zoom in when a field is tapped** (text under 16 px) and stay zoomed | Every `textarea`; fields inside gate rules, time windows and places | 13.6 and 14.7 px |
| 8 | **Two fields side by side** squeeze their hints to three words a line, and the labels no longer line up | Forms with `.row` | Filters, Issue, playground |
| 9 | **Checkbox labels fall apart into columns** ("hashbin.org— Read your…") | Consent page, "Also connect", and other labels with several parts | `.check` is a flex box, so each part becomes a column |
| 10 | **The keyboard gets in the way**: it capitalizes and corrects account ids, domains, actions and recovery codes | Most text fields | Few set `autocapitalize` |
| 11 | **No icon on the Home Screen**, though the docs and device checks tell people to put the dashboard there | All pages | No `apple-touch-icon`, no web manifest. Notices on an iPhone work only in a Home Screen app, and the Account page just says that the browser cannot receive them |

Fine already: every page sets the viewport, nothing overflows in landscape, no table scrolls the whole page,
dark mode, one-time codes fill in, and pairing, sign-up and recovery are short.

**Why it was missed.** The phone tests only ask whether the page is wider than 390 px, on a list of pages that
has none of the four that are. Broken words, buried headings and hidden buttons all pass.

## 3. Rules for every page

1. Nothing is wider than the screen from 320 px up. Code may scroll inside its own box.
2. A word, number, date or price is never broken; only ids and addresses may be.
3. What a row's button does is reachable without scrolling sideways.
4. After a tap in the menu, the page's heading is on the screen.
5. Buttons, fields and menu links are at least 44 px high; a link inside a sentence is exempt.
6. Fields have at least 16 px text on a phone, and say what keyboard they want.
7. Fixes go in the shared pieces (`site.css`, `html.js`, `help.js`, the docs kit), not in single pages.

These go in AGENTS.md ("Conventions") with the check that enforces them.

## 4. The work

Each part can ship alone. Parts 1 to 3 remove most of the trouble.

### Part 1. Shared layout (`^phone-css`): built 2027-01-01

In `site.css`, with `table()` and `tableRow()` in `html.js`. Solves 2, 3, 4 and 8, and 7 except in the docs'
example editor (part 7). Tests: `frontend/js/html.test.js`, `frontend/tests/phone.spec.js` (Chromium and WebKit).

- Body text, `td` and `code` in tables wrap with `break-word` instead of `anywhere`, which lets a column shrink
  to one letter. Ids (`.mono`) may still break, and their cells keep at least 9em.
- Tables of **three or more columns** are one card per row where the table has 560 px or less: a phone, and also
  a tablet beside the dashboard's menu, where the first version, which asked for the width of the screen, made
  Roles and Devices worse. Two fields of a card stand side by side when there is room.
- Tables of two columns stay tables. Any other table scrolls in its own box up to 760 px.
- The table's parts carry roles, because `display: block` takes its meaning away from screen readers.
- Make every row with `tableRow()`, also one added to a list later, or it has no labels in its card.
- `.grid-2` fits 320 px; `.row` is one column and `h1` 1.5rem up to 760 px; fields have 16 px text there.

### Part 2. The check (`^phone-check`)

`frontend/tests/phone-check.js` with `expectPhone(page)`: rules 1 to 3, 5 and 6, at 390 and 320 px.

- Call it from `expectHelp()`, which the tests already call in nearly every state of every page; that is what
  made this audit possible. Put the viewport back after.
- Start from `phone.spec.js`, which checks a few pages for rules 1 to 3 and for zoom; its checks move there.
- One test walks every static page, from the files and not from a list. Replace the lists in `site.spec.js` and
  the copies of `scrollWidth <= innerWidth` (about 20) with it.
- Rule 4 is a test of its own: tap each menu entry at 390 × 664, and the `h1` is in view.
- Start with the rules that pass after part 1, and turn on the others as their parts land. No list of exceptions.

### Part 3. The dashboard's top (`^phone-nav`)

Solves 1. On a phone only; the desktop keeps its side menu.

- **Menu:** one button, "Menu: Devices", that opens the list. It closes when an entry is chosen and on Escape.
  In the list, group the entries under short headings (devices and credentials; approval; sites; account;
  developers), on desktop too. "Revoke everything" stays last, and apart.
- **Account box:** one line, the balance and the account. The account stays visible, because people have
  approved things in the wrong one (`^multi-device`). Add credit, Sign out and "Use this browser as a device"
  move under "What is this?", renamed "Account and sign-out". Warnings (takeover, first passkey) stay open.
- On a change of page, `render()` in `dashboard.js` scrolls to the top and moves the focus to the heading,
  which also tells a screen reader that the page changed.

### Part 4. Touch (`^phone-touch`)

Solves 6 and 9.

- Up to 760 px and for `(pointer: coarse)`: 44 px for buttons, fields, selects, menu, header and footer links,
  and `summary`; 20 px checkboxes with the whole label as target. `.small` buttons keep their small text.
- Space between a destructive button and its neighbour: at least 8 px.
- `checkLabel()` puts the label's parts in one `span`; the labels built by hand use `checkLabel()`.

### Part 5. Pages where people decide (`^phone-decide`)

Solves 5, on `approve.html`, `authorize.html` and `gate.html`.

- On a phone the intro is its first sentence; the rest goes under "More about this page".
- First who asks, which account, what it may do, where and for how long, and the price; then the decision.
  Kind, key, thumbprint and the JSON go in a closed "Technical details" **below** the decision.
- No Approve button that floats over the page: nobody should approve without passing what is asked. The aim is
  Approve within two screens for a request with one site.
- The same facts stay in the page: `approve.test.js` and `authorize.test.js` say which.

### Part 6. Keyboards (`^phone-keys`)

Solves 10. One helper beside `labeled()` for fields that hold an id, domain, action, address or code:
`autocapitalize="none" autocorrect="off" spellcheck="false"`; `inputmode="decimal"` for money and coordinates,
`numeric` for whole numbers, `url` for addresses. Names and descriptions keep the normal keyboard. Add to the
check: a text field says one or the other.

### Part 7. Docs kit (`^phone-docs`)

`kit.css` and the reference generator (`packages/docs-kit/node/reference.mjs`) get parts 1 and 4 too: labels on
the parameter tables, and 16 px in the example editor **and** the coloured text behind it, which have to match.
Needs a new `KIT_VERSION`, a release and `npm run docs:generate`; the sibling sites then vendor it.
`owner-steps.html` has five columns and is the one guide to label by hand.

### Part 8. Home Screen (`^phone-icon`)

Solves 11. `apple-touch-icon`, a web manifest that opens `/app.html`, and `theme-color`, in the pages and in
the layout in `scripts/docs-config.mjs`. Where notices are not possible in Safari on an iPhone, the Account
page says to add the dashboard to the Home Screen and turn them on there.

### Then, on a real phone (`^phone-real`, the owner)

With the sitting planned for `^md-real-devices`: open the dashboard, change page from the menu, revoke a test
device, approve a request, type in a grants field (no zoom), and do it once with larger text set in the phone.

## 5. What the prototype showed

Parts 1, 3 and 4 as plain CSS, measured like the audit, before any of it was built.

| | Before | After |
|---|---|---|
| Dashboard heading, of 664 px | 610 | 304 |
| Broken words in tables on static pages, 390 px | 441 | 0 |
| The same on Devices / Roles / Transactions | 23 / 43 / 14 | 2 / 4 / 0 (key thumbprints) |
| Row buttons off screen on Devices and Enrollment tokens | 2 | 0 |
| Controls under 44 px on Credentials | 48 of 52 | 9 of 30 |
| Static pages wider than 390 px | 4 | 0 |

The cost: lists get longer (Credentials by 14%, API keys by 13%; Devices and Address lists get shorter).
304 px can go lower: the prototype only hid parts of the account box.
