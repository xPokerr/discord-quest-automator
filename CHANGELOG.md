# Changelog

## 2026.12.15 — Fix: videos labelled in minutes were not started

- Regression from 2026.12.12: the strict watch matcher only knew seconds ("Guarda 59 s"), so tiles
  labelled "Guarda 1m" were ignored and those videos never started. The matcher now accepts
  seconds, minutes, hours and mm:ss ("Guarda 1m", "Guarda 2 minuti", "Riprendi 1:30", "Watch 1h").
  "Guarda ora" and the other external CTAs are still refused.

## 2026.12.14 — Desktop-only quests are skipped in the browser

- Checked on a real PLAY_ON_DESKTOP quest: `POST /quests/{id}/heartbeat` from a web session is
  refused with HTTP 401 (code 40001), also when sending desktop client headers, while other
  authenticated calls from the same session return 200. Play/stream quests therefore cannot be
  completed from a browser.
- New `isDesktopOnly(quest)`: in a browser, quests whose tasks are all PLAY_ON_DESKTOP /
  STREAM_ON_DESKTOP (or that mix a desktop task with `joinOperator: "and"`) are no longer accepted
  by the UI automation and no longer enter the standard queue. Quests that also offer a
  browser-completable task (e.g. WATCH_VIDEO with "or") are unaffected. The desktop app is
  unchanged.
- The status log reports them once per minute as skipped.

## 2026.12.13 — Self-updating installs

- Header completed for distribution: `@author`, `@homepageURL`, `@supportURL`, `@license`,
  `@noframes` (the script now only runs in the top-level Discord page, not in its iframes).
- `@updateURL`/`@downloadURL` point at the raw file on `main`, so every installed copy pulls a new
  `@version` automatically (12h default schedule, or on demand from the manager).
- README documents the release rule: a push is only delivered when `@version` is bumped.

## 2026.12.12 — Fix: external call-to-action clicked on a loop

- A quest tile can carry an external CTA next to the real button ("Guarda ora" -> publisher site,
  "Guarda 59 s" -> video player). `WATCH_RE` matched any label starting with "Guarda", and
  `tileButton()` returns the first match in DOM order, so the script pressed the CTA and opened the
  site in the default browser every 60 seconds.
- The watch matcher is now strict: the bare verb ("Guarda", "Watch") or the verb followed by a
  duration ("Guarda 59 s", "Watch 30s"), nothing else.
- Added `canPress()`: only a visible `<button>` that is not, and does not contain, an `<a href>`,
  and carries no `target`/`formaction`.
- Added `isExternalCtaLabel()` and a last-moment label assertion inside `clickOnce()`: any label
  with an external CTA word ("ora", "now", "wishlist", "acquista", "buy", "scarica", "download",
  "registrati", "scopri", "learn more", "trailer", "installa", "install", "gratis", "free") is
  refused and logged as `🛑 refusing to press an unexpected button`.
- `tests/matchers.test.mjs` covers 30+ real labels (`node --test tests/`), including the exact
  buttons that triggered the bug.
- Added `@updateURL`/`@downloadURL`, and `window.__qauto.debug` exposes the matchers for auditing.

## 2026.12.11 — English release, userscript mode, simpler activity flow

- Whole script and documentation translated to English; logs are prefixed with `[quest-automator]`.
- The same file now runs as a userscript (Tampermonkey/Violentmonkey) or pasted into the console.
  As a userscript it uses `GM_xmlhttpRequest`, so activity missions need no relay.
- Activity flow simplified: the proxy ticket is not needed (verified), the `Referer` header is.
- Strict mode, no dead code, JSDoc on the entry points, injected labels follow the client
  language (`<html lang>`), button matching covers Italian and English.
- Boot waits for Discord's stores instead of failing, which is what a userscript needs.
- `README.md`, `docs/ARCHITECTURE.md`, `CHANGELOG.md`, `LICENSE` (MIT) and a LaunchAgent template
  for the relay.

## 2026.12.10 — Activity missions automated

- `ACHIEVEMENT_IN_ACTIVITY` quests (the controller icon) are completed without playing: enroll via
  API, OAuth code for the quest's application, activity token, progress set to the target, then the
  OAuth grant is revoked.
- The two requests to `discordsays.com` are blocked by Discord's CSP, so they go through
  `GM_xmlhttpRequest` (userscript) or the new local relay `quest-relay.js` on `127.0.0.1:43210`.
- A relay on a public host was ruled out: CSP blocks `fetch`, iframes and popups, and
  `discordsays.com` sends no CORS headers.
- The relay is loopback-only, accepts only Discord origins and forwards only to the two activity
  endpoints.

## Earlier

- **Claim button** next to the filters: counts claimable quests, scrolls to the first one and opens
  its captcha; greyed out with a shake when there is nothing to claim.
- **Incomplete only** filter inside the Filters popout, styled like Discord's own checkboxes.
- **Activity missions made manual** (before the flow above existed) so the script stopped launching
  activities it could not finish.
- **Video, play and stream quests**, the indicator banner, the dynamic queue with its gate and the
  anti-stall watchdog.
