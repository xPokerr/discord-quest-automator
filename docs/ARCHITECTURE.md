# Architecture

Single file, `discord-quest-automation.user.js`, pasted into the Discord console or installed as a
userscript. It never imports anything and never talks to third parties.

```
boot()                     resolves Discord's webpack stores, then starts the modules
  1   UI automation        accept quests, open/close the video player, claim button, filters
  1.5 Indicator            banner + animated outline on the tile being processed
  2   Standard quests      queue: WATCH_VIDEO, PLAY_ON_DESKTOP, STREAM_ON_DESKTOP
  2.5 Activity quests      ACHIEVEMENT_IN_ACTIVITY without playing the activity
  3   Status log           "what is pending and why", every 60s
```

Everything lives inside `boot()`, so nothing leaks into the page except the `__qauto` API object.
As a userscript the page globals are read through `unsafeWindow` (`W` in the code) and the script
waits for Discord's stores instead of failing (`__NOT_READY__`, dense retries for the first minute,
then every 10s).

## Discord internals used

| What | How it is found |
| --- | --- |
| Quest store | module exporting `getQuest` on its prototype |
| API client | module exporting `.get` / `.post` / `.del` |
| Running games store | module exporting `getRunningGames` |
| Stream store | module exporting `getStreamerActiveStreamMetadata` |
| Flux dispatcher | module exporting `flushWaitQueue` on its prototype |

`PLAY_ON_DESKTOP` and `STREAM_ON_DESKTOP` also need `DiscordNative`, so they only run in the
desktop app.

## 1. UI automation (every 5s)

Works on the tiles of the Quests page (`article#quest-tile-<questId>`, the tile id is the quest
id), so only quest buttons are ever clicked. Outside the grid it falls back to buttons that sit
inside a quest context (`[class*="quest" i]`, a tile or a dialog), never to a generic "Accept".

| Button | Action |
| --- | --- |
| Accept quest | enrolls; any confirmation dialog is confirmed |
| Watch N s / Resume N s | opens the player, waits 1s, closes it (Esc, then a visible Close button). Watching enrolls the quest and records real progress |

Per-quest cooldowns (accept 10s, watch 60s). Activity tiles show **Start mission**: the script
never clicks it, because module 2.5 enrolls through the API and does not need the activity.

### 1.5 Claim button and filter

A **Claim quest** button is injected before the sort control of the Quests page. It counts
claimable quests, scrolls to the first one and presses its claim button, which opens the captcha
to solve by hand. The Filters popout gets a **Status → Incomplete only** checkbox that hides
completed tiles. Both are re-asserted every 2s and after every click, because Discord re-renders.

### 1.6 Indicator

A fixed banner (bottom right, survives page changes) plus an animated outline on the tile being
processed. States: working (pulsing dot) and completed (green, pop, auto-hide after 2.2s). Only
`transform` and `opacity` are animated, with a `prefers-reduced-motion` fallback.

## 2. Standard quests

A dynamic queue picks up every enrolled, incomplete, unexpired quest with a supported task, one at
a time, guarded by an in-memory gate so UI actions and quest processing never overlap.

- **WATCH_VIDEO / WATCH_VIDEO_ON_MOBILE**: `POST /quests/{id}/video-progress` with timestamps
  growing by ~7s per step until the target, then a final call with the exact target.
- **PLAY_ON_DESKTOP**: a fake game is pushed into `RunningGameStore` (`RUNNING_GAMES_CHANGE`,
  patched `getRunningGames`/`getGameForPID`); Discord's own heartbeat then credits the time.
- **STREAM_ON_DESKTOP**: `ApplicationStreamingStore.getStreamerActiveStreamMetadata` returns the
  target application; Discord's heartbeat does the rest (another person must be in the voice
  channel).

An anti-stall watchdog skips a quest that has not advanced after `target + 3 minutes`, and every
listener/patch is restored when a quest finishes.

## 2.5 Activity quests

The progress of `ACHIEVEMENT_IN_ACTIVITY` is produced by the activity backend, not by the client,
so the script talks to that backend directly. Flow, verified on the web client on 2026-12-10:

1. **Enroll**: `POST /quests/{id}/enroll` with `{location: 11}` (`QUEST_HOME_DESKTOP`, a numeric
   `questContent` enum). Without enrollment the activity answers
   `403 {"code":260000,"message":"User is not enrolled in the given quest"}`.
2. **OAuth code**: `POST /oauth2/authorize` with query `response_type=code`, `client_id` = the
   quest's application, `scope=identify`, and body `permissions: "0"`, `authorize: true`,
   `integration_type: 1`, a placeholder `location_context`. The response `location` carries the
   `code`.
3. **Activity token**: `POST https://{appId}.discordsays.com/.proxy/acf/authorize` with headers
   `Content-Type: application/json`, `X-Auth-Token: ""`, `X-Discord-Quest-ID` and
   `Referer: https://{appId}.discordsays.com/`, body `{code}` → `{token}`.
4. **Progress**: `POST https://{appId}.discordsays.com/.proxy/acf/quest/progress` with
   `X-Auth-Token: {token}` and the same headers, body `{progress: target, quest_id}` →
   `{"status":"ok"}`. The completion reaches the client through the gateway within seconds.
5. **Cleanup**: grants created by the flow are revoked with `DELETE /oauth2/tokens/{id}`, but only
   if the application had none before: Discord merges requested scopes into an existing grant (and
   never narrows it), so revoking would take the user's own authorization away.

Verified details worth keeping in mind:

- The `Referer` header is mandatory. Without it the endpoint answers
  `500 {"message":"Env data not found"}`.
- The proxy ticket is **not** needed: the flow works without
  `POST /applications/{appId}/proxy-tickets` and with a bare `Referer`.
- The minimal scope `identify` is enough for the activity token. If it fails, the script retries
  once with `identify applications.commands applications.entitlements`.
- If the client does not confirm the completion within 15s the quest is retried (up to 3 times)
  instead of being marked as failed. If no transport is available the quest stays pending and is
  retried every 60s, with a single console warning.

### Transports

Discord's CSP blocks the page in every useful direction (measured with
`securitypolicyviolation` events): `connect-src` allows `*.discordsays.com` only on
`/.discord/prewarm` and `/.discord/csp.json` (plus `http://127.0.0.1:*`), `frame-src` rejects
arbitrary hosts, and `window.open` needs a user gesture. `discordsays.com` sends no CORS headers
either. A relay hosted on GitHub or on a public server is therefore unreachable, which leaves:

1. **`GM_xmlhttpRequest`** (userscript). The request leaves the page, so the CSP does not apply.
   Tampermonkey and Violentmonkey both inject forbidden headers such as `Referer` through
   `declarativeNetRequest`/`webRequest` (visible in Violentmonkey's `src/background/utils/requests.js`),
   which is exactly what step 3 needs.
2. **Local relay** `quest-relay.js` on `127.0.0.1:43210`, allowed by the CSP, for the console mode.

The script prefers the first and falls back to the second.

## 3. Status log

Eight seconds after boot and then every 60s: what is pending and why (activity mission with or
without transport, desktop quest that needs the app, standard tasks). All logs are prefixed with
`[quest-automator]`.

## Localization

Buttons are matched against both the Italian and the English client labels, so the script works
without configuration on either. The labels it injects (claim button, filter, banner) follow
`<html lang>`, which Discord sets to the client language.

## Public API

`window.__qauto` exposes `markTile`, `flashTile`, `completeIndicator`, `finishQuest`, `logStatus`,
`getQuests`, `uiTick`, `scanStandardQuests`, `updateClaimButton`, `onClaimClick`,
`getClaimableQuests`, `findFirstClaimable`, `applyTileVisibility`, `ensureFilterPopout`,
`runActivityQuest` and `findRelay` for manual control from the console.

## When Discord changes

- Selectors and button labels: `WATCH_RE`, `ACCEPT_TEXTS`, `CONFIRM_TEXTS`, `CLAIM_RE`,
  `CLOSE_RE` and the tile selector at the top of module 1.
- Store lookups: the prototype-method predicates at the top of `boot()`.
- Activity flow: the four endpoints in `runActivityQuest`.
