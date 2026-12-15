---
symptom: "Playwright harness against a Vite dev server in another container: 403 (Forbidden), then no microphone button (navigator.mediaDevices undefined)"
tags: [playwright, vite, docker, microphone, harness]
evidence: fixed
card: TER-1359
agent: claude
date: 2026-12-15
---
## Cause

Three things stand between a Playwright container and a web page that records audio from a Vite dev
server running in a sibling container (`th-vite` on a docker network):

1. Vite 6 checks the `Host` header: a host other than localhost/IP (`th-vite`) gets **403**.
2. `http://th-vite:5173` is not a secure context, so `navigator.mediaDevices` is undefined and the
   chat composer has no microphone. `--unsafely-treat-insecure-origin-as-secure` did not help in
   headless Chromium.
3. The chat's microphone only exists while `GET /api/transcriptions/config` answers
   `{ enabled: true }`; a catch-all `{}` mock turns dictation `off` and the button into "Enviar".
   The page also follows the browser's language, so pt-BR labels need `locale: 'pt-BR'`.

## Fix

- Start Vite with `-e VITE_HOST=0.0.0.0` (and `-e __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=th-vite` if
  another container calls it by name).
- Run the Playwright container **inside Vite's network namespace** (`--network container:th-vite`)
  and open `http://localhost:5173`: localhost is a secure context.
- Launch Chromium with `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream`, grant
  `microphone` to the origin, and mock `/api/transcriptions/config` with `{ enabled: true }`.

## How to check

`page.evaluate(() => [isSecureContext, !!navigator.mediaDevices])` returns `[true, true]`, and
`getByRole('button', { name: 'Gravar áudio' })` is visible.
