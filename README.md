# Discord Quest Automator

Completes Discord Quests without playing them: video quests, play-on-desktop, stream and the
one almost nobody automates, the **activity missions** with the controller icon
(`ACHIEVEMENT_IN_ACTIVITY`).

One file, two ways to run it:

- **userscript** (Tampermonkey / Violentmonkey): install and you are done, nothing else to set up;
- **pasted into the console** of `discord.com/app`: activity missions then need the small local
  relay `quest-relay.js`.

## Install as a userscript (recommended)

1. Install [Violentmonkey](https://violentmonkey.github.io/get-it/) or
   [Tampermonkey](https://www.tampermonkey.net/).
2. Open `discord-quest-automation.user.js` (raw URL of this repository): the manager offers the
   installation.
3. Open `https://discord.com/app` and reload once. The script starts by itself.

The script runs in the manager's sandbox, so it reaches Discord's internals through
`unsafeWindow` and sends the two activity requests with `GM_xmlhttpRequest`, which is not subject
to the page CSP. No relay, no local process.

## Limits

Play and stream quests (PLAY_ON_DESKTOP, STREAM_ON_DESKTOP) need the Discord desktop client:
the server rejects their heartbeat from a browser session. In a browser the script leaves them
alone (it does not accept them and does not queue them); in the desktop app it still handles them.

## Updates

Installed copies update themselves. The header points `@updateURL` and `@downloadURL` at the raw
file on `main`, and Tampermonkey/Violentmonkey compare `@version` on their own schedule (12 hours
by default, configurable in the manager settings, plus once at browser start). Nothing to do on
the user side.

When publishing a change, only two rules matter:

1. bump `@version` (e.g. `2026.12.13` → `2026.12.14`); a push without a bump is never picked up;
2. keep the file path on `main`, since the header names that exact raw URL.

Without a bump the installed copy stays put. A fresh check can be forced from the manager's
dashboard (the script's menu → *Check for updates*, or *Utilities → Check for updates*), and a
manual reinstall from the raw URL is always possible.

## Install in the console (activity missions need the relay)

1. Start the relay: `node quest-relay.js` (loopback only, see below).
2. Open `https://discord.com/app`, go to **Quests**, open the DevTools console (`F12`).
3. Paste the content of `discord-quest-automation.user.js` and press Enter.

## What it automates

| Quest type | How | Needs |
| --- | --- | --- |
| `WATCH_VIDEO`, `WATCH_VIDEO_ON_MOBILE` | `POST /quests/{id}/video-progress` with increasing timestamps | nothing |
| `PLAY_ON_DESKTOP`, `STREAM_ON_DESKTOP` | fake game / fake stream in Discord's stores + heartbeat | the desktop app (skipped in the browser) |
| `ACHIEVEMENT_IN_ACTIVITY` | enroll via API, OAuth code for the quest's app, activity token, progress set to the target | userscript, or the local relay |
| `PLAY_ACTIVITY` | not automated | a real activity session in a voice channel |
| `ACHIEVEMENT_IN_GAME` | not automated | the achievement in the retail game |

Rewards are claimed by hand: the script adds a **Claim quest** button next to the filters that
opens the captcha of the first claimable quest. It also adds an **Incomplete only** filter to the
Filters popout.

## Activity missions in one paragraph

The progress of an activity mission is not decided by the Discord client but by the backend of the
activity, so a heartbeat is not enough. The script enrolls in the quest, asks Discord for an OAuth
code for the quest's application (minimal scope `identify`), exchanges it for an activity token on
`https://{appId}.discordsays.com/.proxy/acf/authorize` and posts the target progress to
`/.proxy/acf/quest/progress`. It then revokes the OAuth grant it created (unless the app already
had one, because Discord merges scopes and revoking would remove yours too). Details and the
verified edge cases are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## The local relay

Discord's CSP blocks a page-level `fetch()` to `*.discordsays.com`, and it also blocks iframes and
popups towards arbitrary hosts, so a relay hosted on GitHub or anywhere else on the internet
cannot work. What the CSP does allow is `http://127.0.0.1:*`, which is why the console mode uses a
tiny local forwarder:

```bash
node quest-relay.js        # listens on 127.0.0.1:43210
```

It accepts requests only from `https://discord.com` (and ptb/canary), only `POST /proxy` with the
`X-Quest-Relay: 1` header, and forwards only to `https://{numeric appId}.discordsays.com` on the
two `/.proxy/acf/...` paths. It never logs tokens or tickets. To keep it always on, load
`quest-relay.launchagent.plist` (edit the two paths first).

## Running it in the desktop app

`PLAY_ON_DESKTOP` and `STREAM_ON_DESKTOP` only work there. DevTools are disabled by default: add
`"DANGEROUS_ENABLE_DEVTOOLS_ONLY_ENABLE_IF_YOU_KNOW_WHAT_YOURE_DOING": true` to
`~/Library/Application Support/discord/settings.json` (Windows: `%AppData%\discord\settings.json`),
restart, then `Cmd+Opt+I` (`Ctrl+Shift+I`). Paste the script as usual; activity missions still need
the relay, because the CSP is the same. The script lives until the page is reloaded, so save it as
a DevTools snippet (*Sources → Snippets*) to re-run it with two keys.

## Configuration

Everything is at the top of the script: `ACTIVITY_BYPASS` (set to `false` to leave activity
missions alone), `ACTIVITY_SCOPES`, `ACTIVITY_RELAY_PORTS`, the scan intervals and the cooldowns.

## Click safety

Quest tiles show an external call-to-action next to the real button: the same tile carries
"Guarda ora" (opens a publisher site in your browser) and "Guarda 59 s" (the video player). The
script only presses a watch button whose label is the bare verb or the verb followed by a duration,
never a link and never anything matching an external CTA word. Fixed in 2026.12.12, covered by
`tests/matchers.test.mjs`.

## Risks

Automating quests may violate Discord's Terms of Service, and Discord has been enforcing against
quest automation since 2026. The activity path is the most exposed one, because it really
authorizes the quest's application on your account. Use it on an account you can afford to lose.
The script sends nothing to third parties: tokens and cookies stay in your browser, and the relay
is loopback-only.

## Verified

- Web client, Tampermonkey 5.5.1: an activity mission completed end to end with **no relay**
  (the relay log stayed empty while the quest completed).
- Web client, console mode with the local relay: same result, and the OAuth grant is revoked.
- Web client, Tampermonkey 5.5.1, 2026.12.12: the quest with both "Guarda ora" and "Guarda 59 s" is
  live; with the fixed matcher no external tab opens while the video button still gets pressed.
- Not verified: Violentmonkey (not installed on the test machine; its source shows that it injects
  the `Referer` header through `declarativeNetRequest`/`webRequest`, like Tampermonkey), and the
  desktop app (the page and its CSP are the same, but it was not driven by the test).

## License

MIT, see [LICENSE](LICENSE).
