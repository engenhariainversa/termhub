# termhub security and network guide

For IT and security teams asked to allow **termhub Cloud** (`app.termhub.dev`) with the termhub agent installed on employee machines. It explains how the system connects, what has to be allowed on the firewall, what the agent can do on a machine, and which controls protect it. The same facts apply to a self-hosted install, with your own host names in place of the Cloud ones.

Every statement here is backed by the code in this repository; the source files are listed in [Evidence](#evidence). Things termhub does **not** do yet are listed under [Known limitations](#known-limitations). They are not described as features.

Short version for the firewall ticket:

- The agent only makes **outbound** HTTPS/WebSocket connections on **TCP 443**. It opens **no listening port** on the machine and needs no SSH and no VPN.
- Allow `app.termhub.dev` and `termhub.dev` on 443, with WebSocket upgrades. Allow `registry.npmjs.org` to install and update the agent.
- Behind an **explicit HTTP proxy**, export `HTTPS_PROXY` (and `NO_PROXY`) before `termhub-agent service install`; the agent tunnels through it with `CONNECT`. If you inspect TLS, exempt the termhub hosts or give the agent your corporate CA with `NODE_EXTRA_CA_CERTS`.

## 1. How it works

```
 Browser / phone                 termhub Cloud                    Employee machine
 ───────────────                 ─────────────                    ────────────────
 https://app.termhub.dev  ───►   web app, REST, WebSockets   ◄─── termhub agent (outbound WSS)
 termhub app (iOS/Android) ───►  termhub.dev/api/m, /ws/m    ◄─── hook script (outbound HTTPS POST)
                                                             ◄─── AI CLIs in termhub tabs (MCP over HTTPS)
```

- **Server.** It serves the web app, the REST API and the WebSocket endpoints. In the Cloud it sits behind Cloudflare, which terminates TLS. The server process itself speaks plain HTTP to that reverse proxy and never terminates TLS on its own.
- **Agent** (`@termhub/agent`, npm). It runs on each machine you want to reach, on **macOS or Linux** (Windows through WSL), with Node.js 20+ and tmux. On Linux, `npm i -g` also needs `make`, a C++ compiler and `python3`: node-pty publishes no Linux prebuild, so npm compiles it.
  - It dials out to the server over one persistent WebSocket, `wss://<server>/agent/ws`, and keeps it open.
  - Every terminal is a tmux session on the machine. Its bytes travel over that one socket, multiplexed as channels.
  - The agent runs as the **logged-in user**: a systemd user unit on Linux, a LaunchAgent on macOS. It needs no root, and no admin rights beyond installing tmux (and the build tools on Linux).
- **Web app.** A single-page app served by the server. Every API call and every WebSocket goes to the **same origin** it was loaded from, and the app's own code, styles and fonts are served from that origin too (no CDN, no font host). The one exception is **Google Analytics (GA4, through the Firebase SDK)**, and only after the user accepts cookies in the cookie banner; declining, or withdrawing consent later, keeps it off. When accepted, the browser loads `gtag.js` from `www.googletagmanager.com` and talks to `firebase.googleapis.com`, `firebaseinstallations.googleapis.com` and `*.google-analytics.com` (e.g. `www.google-analytics.com`, `region1.google-analytics.com`). It reports route changes with ids stripped and a few product events, never the user id, e-mail, machine names or terminal content. A build without the `VITE_FIREBASE_*` variables (a self-hosted install, by default) ships no analytics at all. Blocking these hosts does not break the app.
- **Mobile app.** It talks only to `termhub.dev` (`/api/m/v1/*` and `wss://termhub.dev/ws/m/chat`).
- **Monitor hooks** (optional, installed from the app). A small shell script that Claude Code, Codex or the Cursor CLI call on their events. It forwards the event with `curl` as an HTTPS POST to `termhub.dev/api/hooks/events`, so the app can show which tab is waiting for you.
- **Chat.** The termhub chat runs the `claude` CLI **on your own machine**, through the agent, with your own Claude login. That CLI calls back into termhub's MCP endpoint (`termhub.dev/mcp`) with a short-lived token scoped to the run.

### Connection behavior

| Connection | Direction | Keep-alive | Reconnect |
|---|---|---|---|
| Agent ⇄ server (`/agent/ws`) | machine → server | Both sides ping every 20 s; a missed pong drops the socket. The opening handshake times out after 15 s. | Exponential backoff from 1 s to 30 s with jitter. It stops only when the machine's access is revoked (4401) or the protocol is too old. |
| Browser ⇄ server (`/ws/tabs`, `/ws/monitor`, `/ws/chat`, `/ws/sim`) | browser → server | Server pings every 30 s. | Terminal: exponential backoff up to 15 s, 8 attempts. Chat and monitor: every 5 s. |
| Phone ⇄ server (`/ws/m/chat`) | phone → server | Server pings every 30 s. | Backoff from 1 s to 30 s; reconnects immediately when the app returns to the foreground. |
| Hook events | machine → server | One POST per event, 5 s timeout, fire-and-forget. | None needed. |

A proxy or firewall that closes idle connections after **60 s or more** does not disturb these sockets, because each one carries a ping at least every 30 s. On a deploy, the server closes sockets with code 1012 and clients reconnect within seconds; open terminals keep their tmux session.

## 2. Ports and protocols

**On the employee machine**

- **Inbound: none.** The agent never listens on a network port. The only local sockets it opens are client connections to `127.0.0.1` on ports 8100–8199 and 9100–9199. It uses those only when you view an iOS Simulator (macOS), to reach the WebDriverAgent runner. The ranges are enforced both in the protocol schema and by the agent.
- **Outbound:** TCP 443, TLS. The agent's WebSocket, the hook script and the MCP calls all use it.

**Corporate proxies and TLS inspection**

- **Explicit proxy (`HTTPS_PROXY`):** the agent reads `https_proxy`/`HTTPS_PROXY` (and `http_proxy`/`HTTP_PROXY` for a plain `http://` server URL), lower case first, as curl does, and opens its WebSocket through an HTTP `CONNECT` tunnel. TLS to the termhub server still runs end to end inside the tunnel. The proxy may be `http://` or `https://`, with Basic credentials in the URL (`http://user:pass@proxy:3128`, percent-encoded). SOCKS proxies are not supported: the agent reports an error instead of connecting directly. `NO_PROXY`/`no_proxy` lists hosts that skip the proxy: `*`, a domain (which also covers its subdomains, with or without a leading `.` or `*.`), or `host:port`. CIDR ranges are not read.
- **The service needs the variables too.** A systemd unit or LaunchAgent does not inherit your shell. `termhub-agent service install` copies `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` from the shell it runs in into the unit or plist, and prints what it copied. When a value holds a proxy password, the file is made readable only by its owner (`0600`). The Linux unit is refreshed at every agent start, and that refresh keeps the variables that are already in it. To change them, export the new values and run `service install` again. The same variables reach `npm` during the agent's self-update.
- **TLS inspection (MITM):** the agent validates certificates with Node.js's built-in CA list. With inspection by a corporate root CA, either **exempt the termhub hosts from inspection** or point `NODE_EXTRA_CA_CERTS` at a PEM file with that CA before `service install`. Node adds it to the built-in list; it does not replace it.
- **Check it:** `termhub-agent doctor` shows the proxy the agent uses for the server (password hidden), says when `NO_PROXY` exempts the server, and checks that the `NODE_EXTRA_CA_CERTS` file can be read and holds a certificate. `doctor` checks the shell it runs in; the service uses what `service install` wrote.
- The hook script uses `curl`, which honours `https_proxy` when it is set in the CLI's environment.
- **WebSocket:** make sure the proxy or firewall allows `Connection: Upgrade` / `Upgrade: websocket` to `app.termhub.dev` and `termhub.dev`.

## 3. Domains to allow

### Required

| Host | Port | Used by | Why |
|---|---|---|---|
| `app.termhub.dev` | 443 (HTTPS + WSS) | browsers; agent | Web app, REST API, browser WebSockets. The agent WebSocket `wss://app.termhub.dev/agent/ws` also lives here: the `connect` command the app shows uses the app's own address. |
| `termhub.dev` | 443 (HTTPS + WSS) | machines; phones | Hook events (`/api/hooks/events`), MCP endpoint for the chat and agent tabs (`/mcp`), mobile API and WebSocket (`/api/m/v1`, `/ws/m/chat`), the personal runs API (`/api/v1`, a personal token with the `runs` scope), and the website. |
| `registry.npmjs.org` | 443 | machines (install/update) | `npm i -g @termhub/agent`, and later updates from the app's update button, the chat's `update_machine_agent` or the auto-update (on by default since TER-1056). |
| Cloudflare Access for termhub Cloud, `*.cloudflareaccess.com` | 443 | browsers | `app.termhub.dev` is protected by Cloudflare Access, which asks the user to sign in before the app loads. |
| `accounts.google.com` | 443 | browsers | Google sign-in, used by the Cloud's access check and by "Entrar com Google". |

### Optional, per feature

| Host | Used by | Needed for |
|---|---|---|
| Your OS package mirrors or Homebrew | machines | Installing tmux (and, on Linux, the build tools for node-pty) with the install command from Add machine (`brew` on macOS; `apt-get`, `dnf` or `pacman` on Linux). |
| The hosts your AI CLIs already use (e.g. Anthropic for Claude Code, OpenAI for Codex, Google for Gemini) | machines | The CLIs run in termhub tabs exactly as they would in any terminal. termhub adds no host of its own for them; follow each vendor's documentation. |
| `www.googletagmanager.com`, `firebase.googleapis.com`, `firebaseinstallations.googleapis.com`, `*.google-analytics.com` | browsers | Google Analytics in the web app, loaded only after the user accepts cookies. Blocking them only turns analytics off. |
| `github.com` | macOS machines | Only the first time you set up the iOS Simulator viewer (clones Appium's WebDriverAgent). |

The **server** also makes outbound calls, but only from termhub's side: npm (latest agent version and its provenance attestation), Sigstore's TUF mirror `tuf-repo-cdn.sigstore.dev` (the trust root used to verify that attestation), Google (OAuth), the ticket integrations you configure (GitHub, Linear, Jira), the usage endpoints of the AI providers, and Expo (mobile push). Your network does not need to allow those. They are listed for self-hosters in [Evidence](#evidence).

A self-hosted server behind an **explicit proxy** reaches them through it: the server image sets `NODE_USE_ENV_PROXY=1`, so `fetch`, `http` and `https` honour `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` once you set them in the server's environment (Node.js 22.21 or later; outside the image, set `NODE_USE_ENV_PROXY=1` yourself). List the compose services in `NO_PROXY` (`whisper,embed,mailpit,localhost,127.0.0.1`), or the server will send its own internal calls to the proxy. SMTP does not use those variables: set `SMTP_PROXY=http://proxy:3128` and the mail connection tunnels through the proxy with `CONNECT`.

## 4. What the agent installs and can do

**Installation**

- **The npm package** `@termhub/agent`, installed globally. It is published from GitHub Actions with **npm provenance**, so `npm view @termhub/agent` and `npm audit signatures` can tie each release to the public workflow that built it.
- **Updates** (the update button, the chat's `update_machine_agent` and the auto-update, on by default) install only a release the **server verified**. When npm reports a new latest version, the server reads its `dist.integrity` (it must be `sha512-…`), fetches the release's SLSA provenance attestation from the npm registry and verifies it with Sigstore: the certificate chain, the transparency log, and the signer, which must be this repository's `publish-agent.yml` workflow on `main` or an `agent-vX.Y.Z` tag. The signed statement must name `pkg:npm/%40termhub/agent@<version>` with that same SHA-512. A release that fails is logged and not offered; the previous verified release stays. The update carries the verified integrity, and agents from 0.22.0 download the tarball, check its SHA-512 against it and install that file (older agents install by version). Limits: the check covers the `@termhub/agent` tarball, not its dependencies (`ws`, `zod`, `node-pty`), which npm resolves by semver range at install time; and the server needs to reach `tuf-repo-cdn.sigstore.dev` besides `registry.npmjs.org` (the trust root is cached under the OS temp dir). The server asks npm once an hour with an anonymous `GET`, and skips the poll while no agent is connected.
- **The config file** `~/.termhub/config.json`, created with mode `0600` in a `0700` directory. It holds the server URL and the machine id; next to it, `device-key.pem` (also `0600`) holds the machine's Ed25519 private key. An agent paired before 0.25.0 keeps its permanent token in `config.json` instead, until the machine is paired again.
- **The service** (`termhub-agent service install`):
  - Linux: a systemd **user** unit, `systemctl --user`. Keeping it running after logout requires `loginctl enable-linger`.
  - macOS: a **LaunchAgent** in `~/Library/LaunchAgents`.
  - Either way it runs as the user, not as root.
- **Monitor hooks** (optional, from the app):
  - the script `~/.termhub/bin/termhub-hook`;
  - its settings file `~/.termhub/hook.env` (mode `0600`);
  - entries merged into `~/.claude*/settings.json`, `~/.codex/config.toml` and `~/.cursor/hooks.json`.
  - Uninstalling from the app removes them.
- **Removing the agent.** Deleting an online machine whose agent is 0.22.0 or newer can also uninstall it (the "uninstall from the machine" option, on by default): the server removes the monitor hooks, kills the tmux sessions of the machine's tabs, then asks the agent to remove its service definition, its config file and its device key (or its old token) and stop. If removing the hooks or the agent fails, nothing is deleted and the error is shown. The npm package stays installed. For an offline machine or an older agent, run on the machine: `termhub-agent service uninstall`, `termhub-agent disconnect`, `npm rm -g @termhub/agent`.
- **Per-tab MCP config** for agents started from termhub: `~/.termhub/tabs/<tab>/`, deleted when the tab closes.

**What the server can ask the agent to do**

The server cannot send the agent an arbitrary shell command. It can only call a **closed list of named operations**, and every operation's parameters are validated with a schema on both ends. The list:

- open, list, resize, capture, scroll and close tmux sessions; type text or press keys from a fixed key list;
- list and create folders;
- detect installed tools; read hardware stats;
- paste a file into a tab;
- install or remove the monitor hooks;
- update the agent to a release the server verified (version and SHA-512 integrity);
- uninstall itself (service definition and config) when the machine is deleted with that option;
- read the local AI CLI login to show usage limits (see section 5);
- read `gh auth token`, only when you create a GitHub integration from the chat, and only after you confirm the card;
- scan the repository's `docs/` for the chat's memory;
- read one file you asked the chat to show you (`file.share`, agent 0.34.0+): only the chat's kinds (images, PDF, Word, Excel, audio, video, text), at most 25 MB, under your home or the temp dirs and never in a dot folder, and never a secret (keys, `.env`, credentials, keychains, `~/.ssh`, the AI CLIs' config dirs) — the agent checks the path and the file a link resolves to. From the chat it runs only after you confirm the card or trust that folder; an agent tab shares only from its own folder;
- iOS Simulator actions (macOS).

A terminal tab is a real shell. Whoever can type into that tab — you in the browser, or the chat once you approve it — can run anything the user can run. The controls in section 5 decide **who** can type.

## 5. Threat model and controls

### Who can send input to a machine

1. **The signed-in user**, in their own tabs. Data is scoped by owner: another user's machines, projects and tabs answer 404.
2. **A personal API token** (MCP) the user created. Its scopes (`read`, `tasks`, `terminals`, `memory`) are intersected with the user's role, its expiry is optional, and it is limited to 120 calls per minute. It can be revoked at any time and stops working on the next call.
   - termhub also mints tokens of its own, shown apart on Settings › API tokens (TER-1191): the chat gets a new gated token for every run (24 h, the conversation's previous one revoked at once), and every agent tab gets one limited to its memory tools (30 days at most, revoked with the tab). "Revoke idle" revokes the live ones unused for 7 days. Revoked or expired system tokens are deleted after 30 days, and a person's own revoked tokens after 90; a token a tab still names as its opener stays while the tab exists.
3. **The chat.** Every action that changes something becomes a **confirmation card** and nothing runs until a person approves it.
   - Approvals are single-use and expire after 24 h.
   - The following always need a card, and no permission grant can cover them:
     - deleting a card, pushing a ticket status;
     - creating an integration, changing a project's repository or machine links;
     - answering an agent's permission prompt.
   - Grants the user gives the chat are narrow and capped per hour. Some last 24 h ("this tab" or "this project"); a "Liberar sem prazo" grant for one project lasts until revoked. Any grant can be revoked from the web or the phone.
   - **Commands (`run_command`, TER-1081).** A command runs without a card only when it is one simple command, typed in a shell tab (no agent reporting in it, and no agent input box or dialog on its screen), and either is on the read-only default list (`git status/log/diff/show/shortlog/rev-list/blame/ls-files`, also after `--no-pager`, listing `git branch`, `git remote [-v]`, `gh pr view/checks/list/diff`, `gh run view/list`, `ls`, `pwd`, `df`, `du`, `ps`, `uptime`, `which`, `whoami`, `uname`, `cat`/`head`/`tail` of relative paths, `<program> --version`; on for every user, off in "Permissões do chat") or matches a command rule the person created — one command, or the first words of a command, in one project or all of them, on every machine or some, with an optional expiry. A rule is only born from the person's click: the buttons on a command's confirmation card, or a `propose_command_rule` card. Whatever the rules say, these always ask: anything the parser does not read as one simple command (`;`, `&&`, `|`, redirections, `$`, backticks, globs, braces, `!`, a newline or any control character, a backslash), an environment assignment before the program, `sudo`/`su`/`doas`, `rm`, `kill` and its kin, power and disk tools, `eval`/`source`/`env`, `git push --force` (any spelling, `+ref`, deletes), `git reset --hard`, `git clean`, git's `-c`/`--exec-path`, `find -exec/-delete`, and any word naming a secret (`.env`, keys, `.ssh`, credentials, tokens). A prefix rule never covers `ssh`, a shell, `xargs` or another program that runs the rest of its arguments; only an exact rule can. Each rule covers 60 commands per hour and the default list 120; past that, cards again. A command that would ask only because of the trimming around it (a leading `clear;`, a trailing `| tail -N`, `| head -N`, `| cat`) is refused with no card, naming the simple form and `lines` (TER-1168): the pipe stays on the core that always asks. Every command run this way is an audit row (command, rule, tab, machine, time) and a line in the chat's trail. Residual risk: what the shell in the tab actually is (an `ssh` session left open in it, a REPL) is not visible to the gate.
4. **Administrators.** Role-based permissions (`resource:action`) are checked centrally on every route. An admin role bypasses them, and admins can view other users' data.

### Authentication

- **Web login:**
  - by e-mail code: 6 digits, 10-minute expiry, 5 attempts per code, at most 3 codes per 10 min;
  - by password, hashed with **argon2id** (64 MiB, t=3);
  - with Google (PKCE, verified e-mail required);
  - and, in the Cloud, behind Cloudflare Access.
  - Repeated failures lock the e-mail and the IP progressively, up to 1 h.
  - There is no public sign-up: accounts are invited by an admin (Google sign-up of unknown accounts is off by default).
- **Sessions:**
  - a 256-bit random token; only its SHA-256 is stored;
  - an `HttpOnly`, `SameSite=Lax`, `Secure` cookie;
  - CSRF double-submit on every state-changing request;
  - an Origin check on WebSockets.
- **Machines:**
  - the app shows a 256-bit pairing token (`thb_ag_…`) once; it works **once**, for **15 minutes**, and the server stores only its SHA-256;
  - `termhub-agent connect` generates an Ed25519 key pair on the machine and trades the pairing token plus the public key for the machine; the token is burnt and the private key never leaves the machine;
  - every connection then proves possession: the server sends a fresh nonce in the handshake and the agent signs `nonce ‖ machine id ‖ timestamp`. A token leaked from a terminal, a screenshot or a shell history is useless once used; a stolen `~/.termhub` directory is still a risk;
  - machines paired before (agent < 0.25.0) keep their permanent bearer token until someone uses "Parear de novo"; the app marks them and asks to update;
  - **"Parear de novo" or deleting the machine drops the live connection immediately** (close 4401), revokes the key (or the old token), and the agent stops retrying.
- **Phones:**
  - enrolment is approved by the owner on the web, and the same code is shown on both screens;
  - the phone holds a P-256 key in the platform keystore and signs every request with it (DPoP, ES256);
  - access tokens last 15 min, and renewing one needs the key plus a PIN-derived proof;
  - 3 wrong PINs lock the phone for 15 min, and 6 revoke it.

### Data in transit and at rest

- **In transit:** all client connections use TLS (HTTPS/WSS on 443), terminated by the Cloud's edge. Inside the hosting environment, the server talks to its database and helper services over a private network.
  - The database connection does not use TLS: in the compose setup the server and Postgres share a private network. If you self-host against a managed database across a network you do not control, add `sslmode=require` (or `verify-full` with the provider's CA) to `DATABASE_URL`.
  - The speech-to-text (`whisper`) and embeddings (`embed`) services each require a shared secret (`WHISPER_SECRET`, `EMBED_SECRET`) and refuse every request while it is empty, so reaching the private network is not enough to use them.
  - In production the server refuses to start with the compose fallback database password (`termhub`); set `POSTGRES_PASSWORD`.
- **At rest:**
  - integration tokens (GitHub, Jira, Linear) are encrypted with **AES-256-GCM**;
  - every credential termhub issues (session, API, agent, hook, mobile) is stored only as a hash;
  - other data is stored in the database as is (see [Known limitations](#known-limitations)).
- **Terminal content is never written to the server logs.** Logs carry metadata only (tab, machine, sizes), and cookies and authorization headers are redacted.
- **Access records (Marco Civil, art. 15).** The server keeps a record of every access to the application for 6 months, as Brazilian law requires of an application provider:
  - one row per API response and per WebSocket upgrade, in the `access_logs` table of the database, so the records survive the blue/green deploys that recreate the app containers;
  - each row holds only the date and time, the client IP (the one Cloudflare forwards), the user when known (session, API token), the kind (`http` or `ws`), the method, the route and the status;
  - the route is the server's route pattern (`/api/tabs/:id`), or the path for a WebSocket; never the query string, a request or response body, terminal or chat content, login codes or headers;
  - static files, the single-page app's own pages and the healthcheck probes (`/api/ready`, `/api/health`) are not recorded;
  - records are written in batches every few seconds, off the request's path; if the database does not take them, they wait in memory up to a ceiling, past which the oldest are dropped and the count is logged;
  - rotation: an hourly job deletes the records older than 190 days (6 months plus a margin). Rows have no link to the account, so deleting an account does not remove its records before their 6 months are over;
  - the records are read only by the operator, through the database, for example to answer a court order. They are not shown in the app.
- **What the server keeps from your terminals:**
  - it does not store the terminal stream or scrollback;
  - it keeps each tab's latest status and the AI agent's last answer, which show on the home page and in the chat;
  - it keeps the chat conversation, and the commands or text the chat proposed on its cards;
  - voice dictation audio is transcribed in memory and never written to the server's disk.

### Credentials that belong to the machine

- **AI subscription logins** (Claude, ChatGPT/Codex, Gemini, Antigravity): the credential is read **and used** on the machine that holds it, and never travels to the server.
  - **Agent machines** (agent 0.20.0 or later): to show usage limits, the agent reads the CLI's login on demand, queries the provider's usage endpoint itself and returns only the usage numbers.
  - **SSH machines:** the server runs a script on the machine that reads the login and calls the provider with `curl` there; the token is passed to `curl` on stdin, so it is neither printed nor on a command line. The server receives only the provider's response. The machine needs `curl`.
  - **The local machine** (the server's own host): the server process does the same in-process, since the credential is already on that host.
  - **Older agents** do not fall back to sending the credential: the account card says to update the agent, and shows no usage until then.
  - Nothing is stored: only the usage numbers are cached, in memory.
  - **The query can be turned off per machine** (Máquinas › the machine, "Consultar o uso das contas de IA", on by default). When off, termhub does not read the credential at all and that machine's accounts show no usage bars; everything else keeps working.
- **The chat's Claude login** never leaves the machine: the CLI runs there.
- **`gh auth token`** is read only when you confirm a "create GitHub integration" card. It is then stored encrypted, like any integration token.

### Revocation checklist

| To cut off… | Do this | Effect |
|---|---|---|
| A machine | Máquinas › the machine › Agente › Parear de novo, or delete the machine | The live connection closes at once with 4401; the agent exits and its service stops retrying. |
| An API token | Settings › API tokens › revoke | The next call is refused. |
| A phone | Settings › Devices › revoke | Its WebSocket closes with 4401 and its tokens are refused. |
| A chat grant | the grant's "revoke" button (web or phone) | The next action asks again. |
| A chat command rule | Permissões do chat › Comandos liberados › Revogar (web), or "Revogar" on the card that created it | The next command it covered asks again. |
| A user | Admin › Users › remove | The account and everything it owns are deleted at once: machines (their agents are disconnected), projects, integrations, sessions, tokens, devices, conversations and attachment files. |
| Your own account | Perfil (web) or Ajustes (app) › Excluir minha conta, or `termhub.dev/delete-account` | The account is deactivated at once (sessions end; API and device tokens are refused) and deleted for good after 30 days, with the same cascade as above. Signing in during the 30 days can cancel it. |
| On the machine itself | `termhub-agent service uninstall`, `termhub-agent disconnect`, `npm rm -g @termhub/agent` | Removes the service and the local config. Remove the monitor hooks first from the machine's page in the app ("Remover" on the hooks card). |

## 6. Checklist for IT

1. **Egress on TCP 443**, with WebSocket upgrades allowed, to:
   - `app.termhub.dev`
   - `termhub.dev`
   - `registry.npmjs.org`
   - Cloudflare Access (`*.cloudflareaccess.com`) and `accounts.google.com`, for browsers.
2. **No inbound rule** on the machines. No SSH, no VPN, no port forwarding.
3. **Exempt those hosts from TLS inspection**, or install your corporate CA for the agent with `NODE_EXTRA_CA_CERTS`.
4. **Proxy:** direct egress, a transparent proxy, or an explicit HTTP proxy that allows `CONNECT` to port 443, exported as `HTTPS_PROXY` before `termhub-agent service install`.
5. **Machine prerequisites:** macOS or Linux, Node.js 20+, tmux, and a user account; on Linux, also `make`, a C++ compiler and `python3` (`build-essential python3` on apt, `"Development Tools" python3` on dnf, `base-devel python` on pacman). No root, apart from installing those packages with your package manager.
6. Optional: the hosts of the AI CLIs your users run (the usage bars query `api.anthropic.com`, `chatgpt.com` and `cloudcode-pa.googleapis.com` from the machine), and your package mirrors for tmux and the build tools.
7. **Test from the machine:**
   ```bash
   npm i -g @termhub/agent                # reaches registry.npmjs.org
   termhub-agent connect --url https://app.termhub.dev --token <pairing token from the app>
   termhub-agent doctor                   # "✓ Servidor" = credential, TLS and WebSocket all got through
                                          # "✓ Hooks do monitor (termhub.dev)", "✓ MCP das abas (termhub.dev)" = hooks/MCP host reachable
   termhub-agent status                   # "conectado ✓"
   ```
   `doctor` and `status` open a real WebSocket to `/agent/ws` with `probe: true`. The server checks the credential (the signed nonce, or the old token), sends back the addresses the hooks and the tabs' MCP use (`HOOKS_URL`, `MCP_URL`) and answers "probe-ok" without taking over the live session. Pairing rides the same `/agent/ws` path, so a firewall or Access rule that lets the agent through needs nothing else. `doctor` (agent 0.23.0 or newer) then sends an empty POST without a token to each of those addresses and expects termhub's 401: any other answer (a proxy page, a Cloudflare Access redirect) or no answer is a ✗ with the URL to allow. Behind an explicit proxy that POST takes the same `CONNECT` tunnel as the WebSocket (agent 0.28.0 or newer). Otherwise the agent connects while the monitor stays silent, with no warning.

   The machine's page in the app (Agente tab, "Endereços dos hooks e do MCP") runs the same check from the machine through the agent. With an older agent, test the hooks host by hand: `curl -sS -o /dev/null -w '%{http_code}\n' -X POST https://termhub.dev/api/hooks/events` (401 = reachable).

## Known limitations

These are open gaps, each tracked on the termhub board:

- The agent does not support SOCKS proxies, proxy authentication other than Basic (no NTLM or Kerberos), PAC files, or CIDR ranges in `NO_PROXY`.
- There is no SSO (SAML or generic OIDC), SCIM or multi-factor authentication for web users. The options are e-mail code, password, Google and Cloudflare Access (TER-581).
- There is no security audit trail for logins, role changes, admin "view as" or token management, and no audit export. Chat actions and phone events are recorded and visible in the app (TER-577).
- Sessions last 30 days with no idle timeout, and there is no "sign out everywhere" (TER-580).
- Chat messages, proposed commands, the agent's last answers and chat attachments are stored unencrypted in the database or on disk, with no retention limit; they are deleted with the conversation, project or user (TER-582).
- The app sends `nosniff`, `X-Frame-Options: DENY` and `Referrer-Policy`, but no HSTS or CSP of its own (TER-579).
- Machines paired before agent 0.25.0 keep a permanent token until they are paired again ("Parear de novo", TER-1017). Deleting a machine uninstalls the agent only when the machine is online on agent 0.22.0 or newer; otherwise the manual steps in section 4 apply.

## Evidence

Paths are relative to the repository root.

| Claim | Where |
|---|---|
| Agent dials `wss://<url>/agent/ws` with a signed nonce (device key) or, before 0.25.0, a bearer token; 20 s ping; 15 s handshake timeout; 1–30 s backoff | `apps/agent/src/client.ts` |
| `HTTPS_PROXY`/`NO_PROXY` handling and the `CONNECT` tunnel | `apps/agent/src/proxy.ts` |
| Proxy and CA variables written into the unit/plist by `service install` | `apps/agent/src/service/systemd.ts`, `apps/agent/src/service/launchd.ts` |
| Agent has no listening socket; loopback-only TCP to WDA port ranges | `apps/agent/src/tcp.ts`, `packages/agent-protocol/src/rpc.ts` (`isWdaPort`), `packages/agent-protocol/src/messages.ts` (`tcpOpenParams`) |
| Closed list of agent operations | `apps/agent/src/rpc/index.ts`, `packages/agent-protocol/src/rpc.ts` |
| Config file `0600`/`0700` | `apps/agent/src/config.ts` |
| User-level service | `apps/agent/src/service/systemd.ts`, `apps/agent/src/service/launchd.ts` |
| `connect` command uses the app's origin | `apps/web/src/components/AgentEnrollment.tsx` |
| Probe used by `doctor`/`status`; hooks/MCP addresses in `probe_info`, checked with a POST expecting 401 | `apps/agent/src/run.ts` (`checkServerConnection`), `apps/agent/src/doctor.ts`, `apps/agent/src/rpc/net.ts`, `apps/server/src/agent/ws.ts`, `apps/server/src/routes/machines.ts` (`/network-check`) |
| Hook script posts with curl to `HOOKS_URL` | `packages/machine-ops/src/hooks.ts`, `apps/server/src/config.ts` |
| Hosts routed on `termhub.dev` (hooks, MCP, mobile, runs API) | `deploy/nginx/termhub.dev.conf.tmpl` |
| Server WebSocket endpoints, Origin check, pings, drain with 1012 | `apps/server/src/ws/router.ts`, `apps/server/src/agent/ws.ts`, `apps/server/src/terminal/ws.ts`, `apps/server/src/ws/drain.ts` |
| Web uses same-origin API and WebSockets only; no third-party scripts in `index.html` | `apps/web/src/lib/api.ts`, `apps/web/src/lib/terminal-connection.ts`, `apps/web/index.html` |
| Google Analytics (Firebase SDK) loads only after cookie consent, and not at all without `VITE_FIREBASE_*` | `apps/web/src/lib/analytics.ts`, `apps/web/src/lib/consent.ts` |
| Mobile base URL `termhub.dev`; DPoP ES256; hardware key; PIN proof | `apps/mobile/src/services/api/config.ts`, `apps/mobile/src/services/api/dpop.ts`, `apps/mobile/src/services/key/`, `apps/server/src/mobile/` |
| Pairing token: 256 bits, SHA-256 stored, single use, 15 min; Ed25519 device key and nonce proof; pair again/delete closes with 4401 | `packages/agent-protocol/src/auth.ts`, `apps/server/src/agent/token.ts`, `apps/server/src/agent/ws.ts`, `apps/server/src/routes/machines.ts`, `apps/agent/src/device-key.ts`, `apps/agent/src/commands/connect.ts` |
| Sessions, cookies, CSRF | `apps/server/src/auth/tokens.ts`, `apps/server/src/auth/routes.ts`, `apps/server/src/auth/middleware.ts` |
| argon2id parameters | `apps/server/src/auth/password.ts` |
| Login codes and lockout | `apps/server/src/auth/service.ts`, `apps/server/src/db/repositories/login-attempts.ts` |
| Roles and owner scope | `apps/server/src/auth/permissions.ts`, `apps/server/src/auth/scope.ts` |
| API token scopes, rate limit, revocation | `apps/server/src/auth/api-tokens.ts`, `apps/server/src/mcp/route.ts`, `apps/server/src/mcp/rate-limit.ts` |
| Chat confirmation cards and grants | `apps/server/src/chat/gate.ts`, `apps/server/src/chat/gate-runtime.ts` |
| AES-256-GCM for integration secrets | `apps/server/src/lib/crypto.ts`, `apps/server/src/db/repositories/integrations.ts` |
| Terminal content not logged; header redaction; security headers | `apps/server/src/terminal/ws.ts`, `apps/server/src/app.ts` |
| Access records kept 6 months: what is recorded, batching, hourly purge | `apps/server/src/access-log/recorder.ts`, `apps/server/src/db/repositories/access-logs.ts`, `apps/server/src/ws/router.ts`, `apps/server/src/app.ts` |
| AI credential read and used on the machine, never sent to the server; per-machine switch | `packages/machine-ops/src/ai-credentials.ts`, `packages/machine-ops/src/ai-usage*.ts`, `apps/agent/src/rpc/ai.ts`, `apps/server/src/ai/` |
| `gh auth token` read | `apps/agent/src/rpc/secret.ts`, `apps/server/src/control/integrations.ts` |
| Voice audio not written to disk | `apps/server/src/terminal/transcription.ts` |
| whisper and embed refuse requests without their shared secret; default database password refused in production; outbound proxy | `docker/whisper/auth.py`, `docker/embed/api.py`, `apps/server/src/config.ts`, `Dockerfile` (`NODE_USE_ENV_PROXY`), `apps/server/src/email/mailer.ts` (`SMTP_PROXY`) |
| npm provenance | `.github/workflows/publish-agent.yml` |
| Server verifies each agent release's provenance (Sigstore, signer workflow, subject and SHA-512) before offering it; poll skipped with no agent connected | `apps/server/src/agent/release-verify.ts`, `apps/server/src/agent/latest-version.ts` |
| Update sends the verified integrity; uninstall on delete (hooks, tmux sessions, `agent.uninstall`) | `packages/agent-protocol/src/rpc.ts` (`agent.update`, `agent.uninstall`), `apps/server/src/routes/machines.ts` (`DELETE /:id?uninstall=1`) |
| Server outbound calls (self-hosting): `registry.npmjs.org`, `tuf-repo-cdn.sigstore.dev`, `oauth2.googleapis.com`, `www.googleapis.com`, `api.github.com`, `api.linear.app`, Jira base URL, `api.anthropic.com`, `chatgpt.com`, `cloudcode-pa.googleapis.com` (AI usage, only for accounts on the server's own host), `exp.host`, SMTP, Cloudflare API | `apps/server/src/agent/latest-version.ts`, `apps/server/src/agent/release-verify.ts`, `apps/server/src/auth/google.ts`, `apps/server/src/integrations/`, `packages/machine-ops/src/ai-usage*.ts`, `apps/server/src/mobile/push.ts`, `apps/server/src/email/mailer.ts`, `apps/server/src/cloudflare/access.ts` |
