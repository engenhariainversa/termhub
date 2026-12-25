# Spike: signing in on a machine's browser from termhub (TER-1365)

Date: 2026-12-25. Output: a recommendation, a threat model, phases and suggested cards. No code.

## 1. Problem

An agent drives a browser on a machine and reaches a login page. It will not type the password (Claude in
Chrome [pauses and asks the person](https://code.claude.com/docs/en/chrome) on logins and CAPTCHAs), so the
person has to be at the machine. They are often away, with only the phone.

**Guiding case.** Pedro wants Penpot working on jarvis, a server with no graphical session open. It needs a
browser sign-in. He is out and cannot reach jarvis.

## 2. Recommendation

1. **Build the secure box first, on top of a browser termhub manages on the machine.** The box alone solves
   nothing on a server: there must be a browser to fill, still running after the login. The *managed browser*
   (headless, persistent profile, run by the machine's agent) is the foundation of everything here.
2. **Add the live view of the tab second, on the same foundation.** It covers what a box cannot: CAPTCHA,
   "choose an account", consent screens, unusual pages. Inside it, passwords still go through the box.
3. **Before either, ask whether the machine needs a browser at all.** Many tools accept a device code, an
   access key or a login done on the phone. That is safer and partly works today.
4. **Do not stream the whole screen** (VNC, WebRTC) and do not type through the operating system.

| Option | Phone | No display | Password exposure | CAPTCHA, odd flows | Verdict |
|---|---|---|---|---|---|
| Sign in on the phone (device code, OAuth paste-back, key) | good | yes | none | yes | **first choice when offered** |
| Secure box + managed browser | good, native keyboard and password manager | yes | sealed to the machine | no | **phase 1** |
| Live view of one tab (CDP screencast) | usable, needs zoom | yes | box used for secret fields | mostly | **phase 2** |
| Box filling the person's everyday Chrome (extension) | good | no | sealed to the machine | no | phase 4, if still wanted |
| VNC / WebRTC of the desktop | poor | needs a virtual display | whole desktop visible, keys in transit | yes | rejected |
| OS-level typing (`osascript`, `xdotool`) | good | no | cannot check which page has the focus | no | rejected |
| Copying cookies from the phone | — | — | hands over whole sessions | — | rejected: phones do not export them |

## 3. What exists today

| Piece | Use here |
|---|---|
| `ai.login.*` (TER-1047): URL on the phone, code pasted back into a hidden tmux session | Pattern for rung 1. Its code reaches the agent through the server in clear, and through the model when the concierge submits it (`SECRET_ARGS`). A password must do neither. |
| Confirmation and question cards, web and app; push; PIN/biometrics (`decisionProofMessage`) | The card, its push and the unlock. |
| Tab MCP (`termhub_tab`, `TAB_TOKEN_TOOLS`), Claude Code and Codex | Where a tab's agent asks for a sign-in. |
| Agent device key, Ed25519 (`device-key.ts`, TER-1017) | Signs the per-request encryption key. Machines on the legacy bearer token have none and must pair again. |
| `tcp` channels, limited to the WDA ports; simulator tab (MJPEG + input) | Model for the live view. The port list must **not** be widened to a CDP port: that would give the server full control of the browser. |
| `share_file` | Can already show a screenshot of the page. |
| Chrome control from tabs | Not termhub's: each CLI brings its own (Claude in Chrome, a browser MCP server). termhub has no handle on that browser. |

Three external limits:

- **The person's normal Chrome cannot be driven over CDP by a launch switch.** Since Chrome 136 the
  remote-debugging switches [are ignored for the default profile](https://developer.chrome.com/blog/remote-debugging-port).
  A separate profile is required.
- **Google may refuse the sign-in** from [headless or automated browsers](https://developers.googleblog.com/en/guidance-to-developers-affected-by-our-effort-to-block-less-secure-browsers-and-applications/).
  We will not disguise the browser; see §6.4.
- **A phone passkey does not work remotely.** The QR flow requires the two devices to be close, checked over
  Bluetooth. That is its phishing protection, not a bug to work around.

### 3.1 Throwaway probe

Run on jarvis (Chrome 153, no `DISPLAY`, no Xvfb) with temporary profiles and a local login page:

| Question | Result |
|---|---|
| Does headless Chrome run with no display or graphical session? | Yes |
| Does `Input.insertText` fill a password field as a real input event? | Yes, `isTrusted: true` |
| Is a persistent cookie kept after a clean restart, and after SIGKILL? | Yes, both |
| Is a *session* cookie kept? | No by default; **yes, in both cases, with "continue where you left off"** set in the profile |
| Can another CDP client attach to the same tab? | Yes |
| **Can an agent with CDP read the password back from the field?** | **Yes**, by reading `value`; the accessibility tree hides it only until the field's type is changed |
| Is WebGL available? | Yes, in software (SwiftShader) |
| Does screencast work? | Yes; a small static page sent 5 frames of about 4 KB |

The read-back row decides the architecture: **filling the field securely is not enough. The model's access to
the browser must be cut while the secret is there.**

Not tested: Penpot itself in this browser, macOS, real sites, memory over days.

## 4. The guiding case, end to end

"Authenticate Penpot" is two different sign-ins.

**A. The CLI signs in to the Penpot MCP server. No browser on jarvis is needed.**

- *With an MCP key:* on the phone, Penpot → Your account → Integrations → MCP Server gives a URL containing
  the key ([docs](https://help.penpot.app/mcp/)). Works today, but the URL is a secret: it must not go through the chat.
- *With OAuth:* `claude mcp login penpot` [prints a URL when there is no local browser](https://code.claude.com/docs/en/mcp).
  The person signs in on the phone, the final redirect to `localhost` fails to load, and they paste that
  address back at the prompt. A self-hosted Penpot offers this only with `PENPOT_MCP_AUTH_URI` set; the
  instance on jarvis does not have it, so today it is the key.

**B. A Penpot file stays open and connected in a browser. This needs a browser on jarvis.** The docs say the
plugin "runs inside your Penpot browser tab"; if the tab closes, the session is gone. A phone tab is suspended
in the background, so it cannot play this role.

Flow for B with phase 1:

1. The agent opens the managed browser on jarvis and goes to Penpot. It lands on the login page.
2. It calls `request_sign_in`. termhub reads the address from the browser itself.
3. The phone gets a push: "Um agente precisa que você entre num site". The card shows the site, the machine,
   the project and a picture of the page.
4. Pedro unlocks with PIN or biometrics, fills in e-mail and password (his password manager may fill them), and taps **Entrar**.
5. The app seals the values for jarvis. The agent there opens them, fills the form in a clean tab and submits.
6. The card says "Login enviado" with a new picture. The model only gets `submitted` and the new address.
7. The agent opens the file, chooses **MCP → Connect**, and works.
8. The browser keeps running. After a reboot, the machine's agent starts it again with the same profile.
   The login remains; the agent repeats step 7, because reconnecting the file is not automatic.

**Does the box solve it alone?** The box plus the managed browser does, because this instance uses e-mail and
password. A box without the managed browser does not. The live view is *not required* here; it would be if the
login had a CAPTCHA or went through another provider.

**With no physical display?** Nothing changes. Headless Chrome needs no monitor, graphical login or virtual display.

**How long does the login last?** Until Penpot expires or revokes it. termhub preserves the cookies; it cannot
extend them. When the session ends, the agent asks again.

**To prove before building the rest (card 1):** that Penpot's editor and plugin work with software WebGL, and
that the tab stays connected for 24 hours.

**Meanwhile, today:** route A with the key works from the phone. Route B does not.

## 5. Threat model

**Protected:** the password and one-time code. **Not protected:** the resulting session. The agent will use the
signed-in site; that is the purpose. The card must say so: "O agente vai poder usar esta conta neste navegador".

| Threat | Defence |
|---|---|
| **Prompt injection asks for a password** on a page the attacker chose | The tool takes no address and no field labels. The address comes from the browser's top frame. The agent's reason is shown separately, marked "Texto do agente". Automatic runs cannot ask in phase 1. |
| **Look-alike domain** | The registrable domain is shown large, with punycode when it has non-ASCII characters. First use of a domain on that machine gets a warning. HTTPS is required, except loopback. Password managers in the web cannot match the domain, so the person's eye is the last check. |
| **Page changes between the card and the fill** | The sealed box is bound to origin, machine, request and expiry. The agent re-checks the origin just before filling and refuses on any change. Fields in a cross-origin iframe are refused. |
| **Form sends the password elsewhere** | The form's target origin is checked; if it differs, the card names it and asks again. |
| **Model reads the field, the request or a planted key logger** | Browser access goes through termhub's proxy. During the fill the model's sessions are cut, and the fill happens in a **new tab the model never touched**. The field is cleared before access returns. |
| **Page repeats the secret** (error text, "show password") | The secret stays in the machine agent's memory until access returns; if it appears in the page, the page is reloaded first. Best effort. |
| **Model poisoned the site's storage or service worker earlier** | Residual. A separate profile per project limits the reach. |
| **Server, database, logs or Cloudflare see it** | Sealed on the device for the machine; the server forwards an opaque blob, kept in memory only, never in `chat_actions.args`, memory or transcript. Requests to this route are not body-logged. |
| **Malicious server swaps the key** | The app pins each machine's key on first use and blocks if it changes; the fingerprint is also shown by `termhub-agent status`. **The web cannot offer this**: the server delivers its code. There, encryption protects against leaks and logs, not against a hostile server. |
| **Someone holding the unlocked phone** | PIN or biometrics on every send, always. Nothing is ever "Permitir sempre". |
| **An admin using "ver como"** | Refused: only the machine's owner can answer, as in `ai.login`. |
| **Hostile code running as the same user on the machine** | **Not defended.** It can read the profile and the browser's memory. The agent CLI has a shell as that user, so this protects against a model that is misled, not against malware. |
| **Repeated requests to tire the person out** | One open request per tab, a cap per hour, and "Recusar e bloquear" for the tab. |

## 6. Design

### 6.1 Managed browser

- Run by `@termhub/agent`, new capability `browser`. Uses the installed Chrome, Chromium or Edge; if there is
  none, the machine screen says how to install it. termhub does not download one.
- Started with a **debugging pipe, not a port**, so nothing else can attach.
- **One profile per project**, under `~/.termhub/browser/<project id>`, mode 0700. Accounts of different
  clients never mix. Session restore on, so session cookies survive restarts.
- A fixed cookie-store mode (`--password-store=basic`, and the macOS equivalent), so an unlocked keyring is
  never needed. A locked macOS keychain already broke logins over SSH
  (`docs/lessons/2026-10-13-login-not-confirmed-keychain-locked-in-ssh-tmux.md`). The cost: cookies are
  protected by file permissions only, like the CLI's own credentials on a server.
- Background throttling off, so a tab such as Penpot's stays awake.
- Lifecycle: off until asked for. "Manter aberto" per project keeps it running and restarts it after a
  reboot; otherwise it closes after 30 idle minutes.
- "Sair de tudo" in the project deletes the profile. Removing the project or uninstalling the agent does too.

### 6.2 How the CLI drives it

The machine's agent exposes a **CDP proxy** on loopback, at an address with a random token per tab. Any browser
MCP server that accepts a CDP endpoint can use it. The proxy:

- limits a tab to its project's profile;
- cuts access while a sign-in is in progress, answering with a clear error;
- always refuses calls that dump cookies.

`start_agent` adds the browser MCP server to the tab when the project has the browser on.

### 6.3 Asking for a sign-in

Two tab tools, plus the same pair for the concierge:

- `request_sign_in({ reason })` → `{ request_id }`. No address, no field names.
- `wait_sign_in({ request_id, timeout_seconds })` → `submitted`, `declined`, `expired`, `page_changed` or
  `needs_person` (CAPTCHA, passkey or an unknown page), with the address after the attempt. Never values.

`submitted` means only that the form was sent. The CLI looks at the page to see whether it worked; termhub
does not guess.

A request lives 5 minutes after the card is opened and at most 30 minutes in total. It is self-mediated in the
gate: the card is the permission. It is stored as metadata only (origin, machine, tab, times, outcome) and
goes to the security trail as `browser.sign_in`.

### 6.4 Kinds of login

| Kind | Phase 1 | Phase 2 |
|---|---|---|
| User and password on one page | box | box |
| User first, password on the next page | box asks for both; agent fills in steps on the same origin | same |
| SMS, e-mail or authenticator code | second card with a one-time code field and the phone's autofill | same |
| Approval on another device | card says "Aprove no seu aparelho"; agent waits | same |
| CAPTCHA, account chooser, consent | `needs_person` | live view |
| "Entrar com Google" | may be refused: suggest another login method | live view, may still be refused |
| Passkey or security key | `needs_person`: use password + code if the site allows | same |
| Saved password in the managed browser | off | off |

If Google refuses the headless browser, the legitimate way out is a normal browser window on the machine,
signed in at the machine or, on a server, through a virtual display. A virtual display needs an extra package
and may still be refused, so it is not promised.

Creating a virtual passkey on the machine is possible but would leave a permanent credential there. Out of scope.

### 6.5 Sealing

1. For each request the machine's agent creates an X25519 key pair, kept in memory, and signs its public half,
   the request id, origin and expiry with the machine's Ed25519 key.
2. The device checks the signature against the pinned machine key, then seals the values with an ephemeral
   X25519 key, HKDF-SHA256 and an authenticated cipher. Machine, request, origin and expiry are authenticated.
3. The server checks owner, state and size, then forwards the blob once.
4. The agent opens it once and discards the key.

Use an existing HPKE implementation (RFC 9180) rather than composing this by hand. The app already ships
`@noble/curves` and `@noble/hashes`; a pure JavaScript cipher keeps the change deliverable over the air. JavaScript
strings cannot be wiped reliably from memory; the forms keep values out of stores and drop them after sending.

### 6.6 The card

App first; same content in the web:

```
┌──────────────────────────────────────┐
│ 🔒 Entrar num site                   │
│ penpot.example.com                   │  read from the browser, large
│ jarvis · Projeto Design · aba Penpot │
│ [ picture of the page            ⤢ ] │
│ Texto do agente: "Preciso abrir o…"  │
│                                      │
│ Usuário ou e-mail  [______________]  │
│ Senha              [__________] 👁   │
│                                      │
│ A senha vai cifrada para jarvis. O   │
│ agente não a vê, mas vai poder usar  │
│ esta conta neste navegador.          │
│ [ Recusar ]              [ Entrar ]  │
└──────────────────────────────────────┘
```

- In the app the card opens a full-height sheet: native keyboard, password manager, one-time code autofill.
  PIN or biometrics comes on **Entrar**.
- The push names no site, because it passes through Expo, Apple and Google.
- The picture is captured before the fill and after access is restored, passes through the server in memory
  and is never stored. Password fields are painted over.
- After sending, the values disappear and the card shows only the outcome, the site and the time.
- It is **not** a chat message: it cannot be quoted, indexed or read by the concierge. Typing a password in the
  composer stays unprotected, so agents must never ask for that.
- Older apps show "Atualize o app para entrar neste site".

### 6.7 Live view (phase 2)

- New `browser` channel between server and agent. It carries frames and a closed list of actions (tap, scroll,
  text, back, reload); never raw CDP, never an address bar.
- `Page.startScreencast` sends frames only when the page changes, so an idle page costs almost nothing. The
  server drops frames for a slow viewer, as in the simulator.
- The tab takes the phone's viewport while watched, so pages show their mobile layout. "Ver como computador" reverts it.
- Focusing a password or code field opens the **secure box**; those keys never travel as live-view input.
- The model is cut off while the person drives. "Devolver ao agente" ends it. One driver at a time.
- Frames are visible to the server in memory, like terminal output. Never logged or stored.
- PIN or biometrics to open. It closes after 10 minutes without a touch.
- In the app, card 8 must first compare a native view with a JavaScript-only one: a native module needs a new store build.

### 6.8 The person's everyday Chrome (phase 4)

On a Mac such as hulk the agent often uses the person's own Chrome, through Claude in Chrome. termhub cannot fill it
safely without its own extension: OS typing cannot verify the page, and the other extension's access cannot be
cut. Until then, recommend the managed browser there too. The person signs in once per site.

## 7. Phases and suggested cards

Not created; they wait for the decisions in §8. Everything ships behind the `browser_sign_in` flag.

| # | Card | Size | Depends on |
|---|---|---|---|
| | **Phase 0: prove it** | | |
| 1 | Spike: Penpot in headless Chrome on jarvis: editor, plugin connected for 24 h, memory, restart | S | — |
| 2 | Docs: signing in without a browser on the machine (key, device code, paste-back) | S | — |
| | **Phase 1: managed browser + secure box** | | |
| 3 | Agent: managed browser (`browser` capability, profile per project, lifecycle, reboot) | L | 1 |
| 4 | Agent: CDP proxy with a token per tab and the cut-off; wire it into `start_agent` | L | 3 |
| 5 | Sealing: per-request keys signed by the machine, pinning in the app, test vectors in the shared package | M | — |
| 6 | Server and agent: request, wait, clean-tab fill, checks from §5, security trail | L | 4, 5 |
| 7 | App and web: the card, one-time code step, push; browser settings in the project | L | 6 |
| | **Phase 2: live view** | | |
| 8 | Live view in the app (channel, touch, secure box on secret fields) | L | 7 |
| 9 | Live view in the web | M | 8 |
| | **Phase 3: coverage** | | |
| 10 | Paste-back of an OAuth address to a CLI prompt through the sealed box | M | 5, 6 |
| 11 | Cursor and Gemini: browser and sign-in tools in the tab | M | 6, TER-1124, TER-1125 |
| | **Phase 4** | | |
| 12 | Spike: termhub extension for the everyday Chrome | M | use of phases 1 and 2 |

If card 1 fails, Penpot needs another route, but phases 1 and 2 still hold for ordinary sites.

Required tests in phase 1: the secret is absent from server logs, database, transcript, MCP results and CDP
events; origin change, replay, expired request, wrong machine and "ver como" are refused; a planted key logger
gets nothing.

## 8. Decisions for Pedro

1. **Separate browser.** Accept a termhub browser with its own logins, instead of your everyday Chrome? *Recommended: yes.*
2. **Who sees the session.** Accept that, after the login, the agent can use that account in that project? *Recommended: yes, with one profile per project.* Without this the feature has no purpose.
3. **Order.** Box first and live view next, or both before release? *Recommended: box first; it covers Penpot.*
4. **Automatic runs.** May they ask for a sign-in? *Recommended: not in phase 1.*

## 9. Impact on other users

Nothing changes for anyone who does not ask for it: the flag is off by default, and once released the browser
is opt-in per project. No browser is installed or started on its own. Linux and macOS agents are covered; a
machine without Chrome, on an old agent or on the legacy token gets an explanation instead of the feature.

**CLIs covered:** Claude Code ✅ · Codex ✅ · Cursor ❌ (no tab MCP today, card 11) · Gemini ❌ (no tab MCP
today, card 11). The secure box, the live view and the managed browser do not depend on the CLI; asking for them does.
