---
symptom: "Landing prerendered into index.html, yet Lighthouse mobile LCP got worse (3.6 s → 4.2 s) than the client-only page"
tags: [landing, prerender, react, lighthouse, performance]
evidence: fixed
card: TER-1334
pr: https://github.com/engenhariainversa/termhub/pull/656
agent: claude
date: 2026-12-12
---
## Cause

Two things, found together while prerendering the home page story:

1. `main.tsx` mounted the app with `createRoot` over the prerendered `#root`. `createRoot` throws the
   server markup away and paints it again once the JS runs, so the largest paint still waits for the
   bundle, now behind a bigger HTML file.
2. The first measurements served `dist/` with `python3 -m http.server`, which does not gzip: 80 KB of
   extra HTML on simulated slow 4G looked like a large regression that production (nginx, `gzip on`)
   does not have.

## Fix

- `main.tsx` calls `hydrateRoot` when the visitor gets exactly the prerendered page (pt, no `perfil`,
  `agente` or `time` in the URL) and `createRoot` on an emptied container otherwise.
- The first client render must match the prerender: anything read from the browser
  (`prefers-reduced-motion`, the cookie banner) moves into an effect; the footer year carries
  `suppressHydrationWarning`.
- Measure with the landing's own `nginx.conf` in a `nginx:1.27-alpine` container (named `th-*`), main
  and branch side by side, never with a server that does not compress.

## How to check

Playwright on the built `dist/` with no console errors on `/?lang=pt` (a hydration mismatch logs one),
and Lighthouse against both builds behind the landing nginx: the branch within a few points of main.
