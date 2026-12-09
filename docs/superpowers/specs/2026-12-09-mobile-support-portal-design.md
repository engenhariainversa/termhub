# Support portal in the mobile app (TER-1281)

Status: follow-up of TER-1248 (`2026-12-09-support-portal-design.md`), which shipped the portal on the web only.
Epic TER-1234, decisions in memory `note:1lbz8gkb6fie`. Ships dark behind the `organizations` flag. Lays the base
for TER-1294 (the approvers' dashboard in the app).

## What the person sees

- **A collaborator who only has the portal** (instance role `ORG_MEMBER`, no `projects` / `machines` / `chat`
  grant, at least one organization): the app opens on a **Suporte** tab; the tab bar shows Suporte and Ajustes
  only. Home redirects to Suporte. Ajustes hides the chat, the automatic work and the chat's push options.
- **Anyone else in an organization**: Ajustes → Suporte → "Portal de suporte" opens the same screen with a back
  button (`/support-portal`).
- The screen: an organization selector (chips, only with two or more; the last one picked is kept on the phone),
  the form (project chips — the only project is picked for the person —, title, description, attachments) and
  **Meus chamados**: the person's own tickets, newest first, with status (Aberto, Em andamento, Aguardando
  aprovação, Recusado, Resolvido, Encerrado), card reference, project, date, attachment count and, on a refused
  ticket, the approver's reason. Never the triage's severity nor its justification: the contract does not even
  carry them.
- Attachments, up to 10: gallery (photos and videos), take a photo, record a video (system camera, up to 5 min),
  record audio (the chat's recorder, `expo-audio`, m4a, attached as is, not transcribed) and any file
  (document picker). Each file uploads as soon as it is picked, unbound until the ticket is sent, as on the web;
  removing one deletes the upload (even one still in flight, once it answers). The form sends only when every
  file is on the server.

JS only: `expo-image-picker`, `expo-document-picker` and `expo-audio` are already in the binary, the camera and
microphone usage strings already exist. Ships by OTA, no `expo.version` bump.

## Server

- The web's `routes/support.ts` is mounted at `/api/m/v1/support` too, with the same dependencies (store, quota,
  triage hooks, decisions). Like `/me`, it is registered **without an instance resource** (`mobileOpenRoutes` in
  `mobile/app.ts`): the mobile auth hook checks the device token and its DPoP proof, and the plugin's own gate is
  the membership of the organization in the path (404 for any other), behind `requireFeature('organizations')`.
- "With PIN" in the card reads as the PIN-unlocked device session: opening a ticket is a write, and the app's
  rule is that only irreversible actions ask for the PIN again. TER-1294's approval (it merges a PR) will ask for
  a PIN proof.
- `GET /me` leaves the `chat` guard: it is the person's own account and a portal-only collaborator has no `chat`
  grant, so they could not read their own organizations before.
- Migration `20261209180000_org_member_devices`: the `ORG_MEMBER` role gets the `devices` grants. Without them a
  collaborator could not approve their own phone's enrolment request on the web, nor use the app's device routes
  (push token, push settings, revoke). Every `devices` route only reads or changes the caller's own phones.
- The web portal shows the "Um aparelho pede acesso à sua conta" banner (it sits outside the app shell, which
  is where the banner lived).

## Contract (`packages/mobile-api/src/support.ts`)

Status and attachment kind enums that tolerate a value a newer server adds (`in_progress`, `file`); the ticket
view without the triage; the body with the server's limits; `SUPPORT_MAX_ATTACHMENTS`, now also the server's
`MAX_TICKET_ATTACHMENTS`.

## Base for TER-1294

- `features/support/model/portal.ts`: `portalOnly`, `mayApprove`, `pickOrg`, status labels and tones.
- `useOrganizations()` / `usePortalOnly()` over the `GET me` store (organizations and grants kept next to the flags).
- The Suporte tab and the Ajustes section are where the dashboard's tab (for a portal-only approver) and button go.
- The mock API answers the portal routes (`seedOrganizations` control); the dashboard's routes go next to them.

**CLIs covered:** not applicable — the portal creates cards; no agent is started or read here.

## Impact on other users

None while `organizations` is off (the default): `/me` returns no organization, the Suporte tab and the Ajustes
section stay hidden and the support routes answer 404. With it on, only members of an organization see the portal
entry; everyone keeps their tabs unless they are a portal-only collaborator. `GET /me` answering without the `chat`
grant exposes only the caller's own account. The `devices` grants go only to the `ORG_MEMBER` role, which exists
only for people an organization invited.
