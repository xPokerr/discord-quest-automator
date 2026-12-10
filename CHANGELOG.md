# Changelog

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
