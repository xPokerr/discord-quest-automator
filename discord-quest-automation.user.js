// ==UserScript==
// @name         Discord Quest Automator
// @namespace    https://github.com/xPokerr/discord-quest-automator
// @version      2026.12.15
// @description  Completes Discord Quests (video, play, stream, activity missions) without playing them
// @author       xPokerr
// @homepageURL  https://github.com/xPokerr/discord-quest-automator
// @supportURL   https://github.com/xPokerr/discord-quest-automator/issues
// @license      MIT
// @match        https://discord.com/*
// @match        https://ptb.discord.com/*
// @match        https://canary.discord.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      discordsays.com
// @connect      *.discordsays.com
// @updateURL    https://raw.githubusercontent.com/xPokerr/discord-quest-automator/main/discord-quest-automation.user.js
// @downloadURL  https://raw.githubusercontent.com/xPokerr/discord-quest-automator/main/discord-quest-automation.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==
//
// The same file runs in two ways:
//   - pasted into the Discord console (activity missions then need the local relay);
//   - installed as a userscript (Tampermonkey/Violentmonkey): GM_xmlhttpRequest runs outside
//     the page, so activity missions need neither the relay nor anything else.
//
// Modules:
//   1   UI automation   accept quests, open/close the video player, claim button, filters
//   1.5 Indicator       banner + animated outline on the tile being processed
//   2   Standard quests video / play-on-desktop / stream-on-desktop queue
//   2.5 Activity quests ACHIEVEMENT_IN_ACTIVITY without playing the activity
//   3   Status log      periodic "what is pending and why"

// W is the real page window: `window` in the console, `unsafeWindow` as a userscript.
const W = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;

const boot = () => {
"use strict";
if (W.__qautoRunning) throw new Error("Quest Automator is already running: reload Discord before pasting it again.");
if (!W.webpackChunkdiscord_app) throw new Error("__NOT_READY__");

const wpRequire = W.webpackChunkdiscord_app.push([[Symbol()], {}, r => r]);
W.webpackChunkdiscord_app.pop();

const ApplicationStreamingStore = Object.values(wpRequire.c).find(x => x?.exports?.A?.__proto__?.getStreamerActiveStreamMetadata)?.exports?.A;
const RunningGameStore = Object.values(wpRequire.c).find(x => x?.exports?.Ay?.getRunningGames)?.exports?.Ay;
const QuestsStore = Object.values(wpRequire.c).find(x => x?.exports?.A?.__proto__?.getQuest)?.exports?.A;
const FluxDispatcher = Object.values(wpRequire.c).find(x => x?.exports?.h?.__proto__?.flushWaitQueue)?.exports?.h;
const api = Object.values(wpRequire.c).find(x => x?.exports?.Bo?.get)?.exports?.Bo;
if (!api || !QuestsStore) throw new Error("__NOT_READY__");
delete W.$;
W.__qautoRunning = true;

/* ---------- Configuration ---------- */
const supportedTasks = ["WATCH_VIDEO", "PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP", "WATCH_VIDEO_ON_MOBILE"];

// Activity missions (ACHIEVEMENT_IN_ACTIVITY, the controller icon). Flow verified on the web
// client on 2026-12-10:
//   1) enroll via API (POST /quests/{id}/enroll, location = QUEST_HOME_DESKTOP)
//   2) OAuth code for the quest's app (POST /oauth2/authorize, minimal scope "identify")
//   3) activity token: POST https://{appId}.discordsays.com/.proxy/acf/authorize   {code}
//   4) progress:       POST https://{appId}.discordsays.com/.proxy/acf/quest/progress {progress: target}
//   5) revoke the OAuth grant created by the flow (only if the app had none before)
// Steps 3-4 need the Referer header of the activity host: without it the endpoint answers
// 500 {"message":"Env data not found"}. The proxy ticket is NOT needed (verified: the flow works
// without /proxy-tickets and with a bare Referer https://{appId}.discordsays.com/).
// Discord's CSP blocks a direct fetch() to *.discordsays.com, so steps 3-4 need
// GM_xmlhttpRequest (userscript) or the local relay quest-relay.js on 127.0.0.1 (console).
const ACTIVITY_BYPASS = true;
const ACTIVITY_RELAY_PORTS = [43210, 23210];
const ACTIVITY_SCOPES = ["identify", "identify applications.commands applications.entitlements"];
const QUEST_CONTENT_HOME_DESKTOP = 11; // questContent enum used by the tiles of the Quests page
const ACTIVITY_TASK = "ACHIEVEMENT_IN_ACTIVITY";

/* ---------- Logging ---------- */
const LOG_PREFIX = "[quest-automator]";
const log = (...args) => console.log(LOG_PREFIX, ...args);

/* ---------- Localization (labels injected into Discord's UI) ---------- */
// Discord sets <html lang> to the client language, which is what we follow.
const LOCALE = String(W.document?.documentElement?.lang || "en").toLowerCase().startsWith("it") ? "it" : "en";
const STRINGS = {
	it: {
		quest: "missione",
		claimButton: "Riscatta missione",
		claimTitle: "Clicca per riscattare la prima missione disponibile",
		claimNone: "Non ci sono missioni riscattabili",
		claimStarted: "Riscatto avviato…",
		claiming: "Riscossione…",
		accepting: "Accettazione…",
		watching: "Watch in corso…",
		filterHeading: "Stato",
		filterLabel: "Solo non completate",
		working: "In elaborazione…",
		completed: "✓ Missione completata!"
	},
	en: {
		quest: "quest",
		claimButton: "Claim quest",
		claimTitle: "Click to claim the first available quest",
		claimNone: "No claimable quests",
		claimStarted: "Claim started…",
		claiming: "Claiming…",
		accepting: "Accepting…",
		watching: "Watching…",
		filterHeading: "Status",
		filterLabel: "Incomplete only",
		working: "Working…",
		completed: "✓ Quest completed!"
	}
};
const T = STRINGS[LOCALE];

/* ---------- Small helpers ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const withTimeout = (promise, ms, label = "timeout") =>
	Promise.race([promise, new Promise((_, rej) => setTimeout(() => rej(new Error(label)), ms))]);
const isVisible = el => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
const buttonText = b => normalizeText(b.textContent);

// In-memory gate for this instance; coordinating across tabs would need a shared lock.
const questGate = {
	owner: null,
	acquire(id) {
		if (!id || this.owner !== null) return false;
		this.owner = id;
		return true;
	},
	release(id) {
		if (this.owner === id) this.owner = null;
	}
};
const gateTestId = "__qauto_gate_test__";
console.assert(questGate.acquire(gateTestId) && !questGate.acquire("__qauto_gate_other__"), "Quest gate does not serialize quests");
questGate.release(gateTestId);
const standardFinishedIds = new Set();

const taskNamesOf = q => Object.keys((q.config?.taskConfig ?? q.config?.taskConfigV2)?.tasks ?? {});
const isActivityOnly = q => {
	const tasks = taskNamesOf(q);
	return tasks.length > 0 && tasks.every(t => t === ACTIVITY_TASK);
};

const DESKTOP_TASKS = ["PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP"];

/**
 * True when a quest can only be completed by the desktop client and we are in a browser.
 * The server refuses the play/stream heartbeat from web sessions (HTTP 401, code 40001, checked
 * on a real quest, also with desktop headers), so such quests can never advance here.
 * With joinOperator "or" a browser-completable task (e.g. WATCH_VIDEO) is enough to keep the
 * quest; with "and" a single desktop task blocks it.
 * @param {object} q
 * @returns {boolean}
 */
function isDesktopOnly(q) {
	if (isApp) return false;
	const tasks = taskNamesOf(q);
	if (!tasks.some(t => DESKTOP_TASKS.includes(t))) return false;
	const op = String((q.config?.taskConfig ?? q.config?.taskConfigV2)?.joinOperator ?? "or").toLowerCase();
	return op === "and" ? true : tasks.every(t => DESKTOP_TASKS.includes(t));
}

/**
 * Quests that still need work: enrolled standard quests and every activity mission
 * (enrolled or not, module 2.5 enrolls them).
 * @returns {object[]}
 */
function getPendingQuests() {
	return [...(QuestsStore?.quests?.values?.() ?? [])].filter(x => {
		const tc = x.config?.taskConfig ?? x.config?.taskConfigV2;
		const tasks = taskNamesOf(x);
		const hasStandard = tasks.some(t => t !== ACTIVITY_TASK && t !== "PLAY_ACTIVITY");
		const activityOnly = !hasStandard && tasks.includes(ACTIVITY_TASK);
		const scriptDone = x._qautoFinished || (hasStandard && standardFinishedIds.has(x.id));
		if (scriptDone || x.userStatus?.completedAt || !tc?.tasks) return false;
		if (isDesktopOnly(x)) return false;
		if (!(new Date(x.config?.expiresAt).getTime() > Date.now())) return false;
		// activity missions do not need to be enrolled beforehand: module 2.5 enrolls them
		if (activityOnly) return true;
		return !!x.userStatus?.enrolledAt && supportedTasks.some(y => tasks.includes(y));
	});
}

const isApp = typeof W.DiscordNative !== "undefined";

// 1. UI automation: accept quests, open "Watch"/"Resume" for 1s then close
//    Driven by the tiles of the Quests page (id="quest-tile-<questId>") so only relevant quests are touched.
const uiCooldown = new Map();
const clickOnce = (key, btn, ms = 20000, isSafe = () => true) => {
	const last = uiCooldown.get(key) || 0;
	if (Date.now() - last < ms) return false;
	if (!btn || !isSafe()) {
		log(`🛑 refusing to press an unexpected button (${key})`);
		return false;
	}
	uiCooldown.set(key, Date.now());
	btn.click();
	return true;
};

/*
 * Click safety.
 *
 * Quest tiles carry external call-to-actions next to the real action button: the same quest can
 * show "Guarda ora" (which opens a browser tab on a publisher site) and "Guarda 59 s" (the video
 * player). Matching by prefix ("^Guarda") therefore ends up opening the external site on a loop,
 * so a watch label must either be the bare verb or the verb followed by a duration, and no label
 * carrying an external CTA word may ever be pressed.
 *
 * @testable-start
 */
const normalizeText = s => (s || "").replace(/\s+/g, " ").trim();

const WATCH_VERBS = ["guarda", "riprendi", "watch", "resume"];
const WATCH_WITH_TIME_RE = /^(?:guarda|riprendi|watch|resume)\s+(?:\d+:\d{2}|\d+(?:[.,]\d+)?\s*(?:h|ore?|hours?|m|min|mins|minuti|minuto|minutes?|s|sec|secs|secondi|secondo|seconds?)?)$/i;
const EXTERNAL_CTA_RE = /\b(?:ora|now|gratis|free|wishlist|acquista|buy|scarica|download|registrati|sign\s*up|scopri|learn\s*more|trailer|installa|install)\b/i;

/**
 * True only for the quest's own video button: "Guarda", "Riprendi 12 s", "Watch 30s", ...
 * Deliberately false for "Guarda ora", "Watch now", "Watch trailer", "Gioca ora".
 * @param {string} label button text
 * @returns {boolean}
 */
const isWatchLabel = label => {
	const value = normalizeText(label).toLowerCase();
	if (!value) return false;
	if (WATCH_VERBS.includes(value)) return true;
	return WATCH_WITH_TIME_RE.test(value);
};

/**
 * True for labels that lead outside Discord (they open a tab in the default browser).
 * @param {string} label button text
 * @returns {boolean}
 */
const isExternalCtaLabel = label => EXTERNAL_CTA_RE.test(normalizeText(label));
/* @testable-end */

const ACCEPT_TEXTS = ["Accetta missione", "Accetta", "Accetta e gioca", "Accept quest", "Accept", "Accept and play"];
const CONFIRM_TEXTS = ["Autorizza", "Conferma", "Continua", "Sì, accetta", "Authorize", "Confirm", "Continue", "Yes, accept"];
const CLAIM_RE = /^(Riscatta|Claim)\b/i;
const CLOSE_RE = /chiudi|close|^x$/i;

const questState = id => {
	const q = QuestsStore?.getQuest?.(id);
	if (!q) return null;
	return {
		enrolled: !!q.userStatus?.enrolledAt,
		completed: !!q.userStatus?.completedAt,
		standardDone: !!q._qautoFinished,
		tasks: Object.keys((q.config?.taskConfig ?? q.config?.taskConfigV2)?.tasks || {}),
		desktopOnly: isDesktopOnly(q)
	};
};

const questTiles = () => [...document.querySelectorAll('article[id^="quest-tile-"]')]
	.map(tile => ({ tile, id: (tile.id || "").replace("quest-tile-", "") }));

// A button we are allowed to press: a real <button>, visible, and never a link.
const canPress = btn => {
	if (!btn || btn.tagName !== "BUTTON" || !isVisible(btn)) return false;
	if (btn.closest("a[href]") || btn.querySelector("a[href]")) return false;
	if (btn.hasAttribute("target") || btn.hasAttribute("formaction")) return false;
	return true;
};

const labelMatches = (btn, matcher) => {
	const t = buttonText(btn);
	return typeof matcher === "string" ? t === matcher : matcher.test(t);
};

const tileButton = (tile, matcher) => [...tile.querySelectorAll("button")].find(b =>
	canPress(b) && !isExternalCtaLabel(buttonText(b)) && labelMatches(b, matcher));

// The quest's own video button: never the external CTA sitting next to it.
const tileWatchButton = tile => [...tile.querySelectorAll("button")].find(b =>
	canPress(b) && isWatchLabel(buttonText(b)));

// fallback for quests outside the grid (Quests panel from the quest bar): only inside a quest context
const inQuestContext = btn => !!btn.closest('[class*="quest" i], [id^="quest-tile-"], [role="dialog"]');
const contextButton = matcher => [...document.querySelectorAll("button")].find(b =>
	canPress(b) && inQuestContext(b) && !isExternalCtaLabel(buttonText(b)) && labelMatches(b, matcher));

const contextWatchButton = () => [...document.querySelectorAll("button")].find(b =>
	canPress(b) && inQuestContext(b) && isWatchLabel(buttonText(b)));

// Manual "Claim quest" button (next to the filters)
const getClaimableQuests = () => [...(QuestsStore?.quests?.values?.() ?? [])].filter(x =>
	x.userStatus?.completedAt && !x.userStatus?.claimedAt &&
	(!x.config?.expiresAt || new Date(x.config.expiresAt).getTime() > Date.now())
);

function findFirstClaimable() {
	const storeList = getClaimableQuests();
	for (const q of storeList) {
		const tile = document.getElementById(`quest-tile-${q.id}`);
		const btn = tile ? tileButton(tile, CLAIM_RE) : null;
		if (btn) return { id: q.id, name: q.config?.messages?.questName || q.id, btn, tile };
		if (tile) return { id: q.id, name: q.config?.messages?.questName || q.id, btn: null, tile };
	}
	for (const { tile, id } of questTiles()) {
		const btn = tileButton(tile, CLAIM_RE);
		if (btn) return { id, name: id, btn, tile };
	}
	const fallbackBtn = contextButton(CLAIM_RE);
	if (fallbackBtn) return { id: "", name: T.quest, btn: fallbackBtn, tile: null };
	return null;
}

async function onClaimClick() {
	const btn = document.getElementById("qauto-claim-btn");
	const target = findFirstClaimable();

	if (!target) {
		if (!btn) return;
		clearTimeout(btn._feedbackTimer);
		btn.classList.add("qauto-anim-shake");
		btn.innerHTML = `<span>${T.claimNone}</span>`;
		btn._feedbackTimer = setTimeout(() => {
			btn.classList.remove("qauto-anim-shake");
			btn._feedbackTimer = null;
			updateClaimButton();
		}, 2000);
		return;
	}

	log(`🎁 Claiming quest: ${target.name} (${target.id || "ui"})`);
	if (target.tile) {
		target.tile.scrollIntoView({ behavior: "smooth", block: "center" });
		flashTile(target.id, T.claiming);
		if (!target.btn) {
			await sleep(300);
			target.btn = tileButton(target.tile, CLAIM_RE);
		}
	}
	if (target.btn) {
		target.btn.click();
	}
	if (btn) {
		clearTimeout(btn._feedbackTimer);
		btn.innerHTML = `<span>${T.claimStarted}</span>`;
		btn._feedbackTimer = setTimeout(() => {
			btn._feedbackTimer = null;
			updateClaimButton();
		}, 3000);
	}
}

function findFilterAnchor() {
	const controls = document.querySelector('[class*="headingControls"]');
	if (controls) {
		const firstBtn = [...controls.children].find(c => c.id !== "qauto-claim-btn" && c.tagName === "BUTTON");
		if (firstBtn) return { parent: controls, before: firstBtn };
	}
	const filterBtn = [...document.querySelectorAll("button")].find(b => {
		const t = buttonText(b).toLowerCase();
		return t.includes("filtri") || t.includes("filter");
	});
	if (filterBtn && filterBtn.parentElement) return { parent: filterBtn.parentElement, before: filterBtn };
	return null;
}

function updateClaimButton() {
	const anchor = findFilterAnchor();
	if (!anchor) return;

	let btn = document.getElementById("qauto-claim-btn");
	if (!btn) {
		btn = document.createElement("button");
		btn.id = "qauto-claim-btn";
		btn.type = "button";
		btn.onclick = onClaimClick;
		anchor.parent.insertBefore(btn, anchor.before);
	} else if (btn.nextElementSibling !== anchor.before && anchor.parent.contains(anchor.before)) {
		anchor.parent.insertBefore(btn, anchor.before);
	}

	if (btn._feedbackTimer) return;

	const claimable = getClaimableQuests();
	const hasClaimable = claimable.length > 0 || !!findFirstClaimable();
	const count = Math.max(claimable.length, hasClaimable ? 1 : 0);

	const giftSvg = `<svg viewBox="0 0 24 24" fill="currentColor" style="width:16px;height:16px;flex-shrink:0"><path d="M19.5 7h-1.63A4 4 0 0 0 12 3.5a4 4 0 0 0-5.87 3.5H4.5A2.5 2.5 0 0 0 2 9.5v2A1.5 1.5 0 0 0 3.5 13H4v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6h.5a1.5 1.5 0 0 0 1.5-1.5v-2A2.5 2.5 0 0 0 19.5 7ZM10.5 5.5a2 2 0 0 1 2 2h-4a2 2 0 0 1 2-2Zm3 0a2 2 0 0 1 2 2h-4a2 2 0 0 1 2-2ZM11 19H6v-6h5v6Zm0-8H4v-1.5a.5.5 0 0 1 .5-.5H11v2Zm7 8h-5v-6h5v6Zm2-8h-7v-2h6.5a.5.5 0 0 1 .5.5V11Z"/></svg>`;

	if (hasClaimable) {
		btn.className = "qauto-claim-active";
		btn.title = T.claimTitle;
		btn.innerHTML = `${giftSvg}<span>${T.claimButton}${count > 1 ? ` (${count})` : ""}</span>`;
	} else {
		btn.className = "qauto-claim-disabled";
		btn.title = T.claimNone;
		btn.innerHTML = `${giftSvg}<span>${T.claimButton}</span>`;
	}
}

// Filter that hides completed quests, injected into the "Filters" popout
let filterOnlyIncomplete = false;

function applyTileVisibility() {
	const active = !!filterOnlyIncomplete;
	document.body.classList.toggle("qauto-filter-incomplete", active);
	const tiles = document.querySelectorAll('article[id^="quest-tile-"]');
	for (const tile of tiles) {
		const id = tile.id.replace("quest-tile-", "");
		const q = QuestsStore?.getQuest?.(id);
		const isCompleted = !!(q?.userStatus?.completedAt) || /Visualizza la ricompensa|Hai riscattato|Completata|View reward|You claimed|Completed/i.test(tile.innerText);
		tile.dataset.qautoCompleted = isCompleted ? "true" : "false";
		const wrapper = tile.parentElement;
		if (active && isCompleted) {
			if (wrapper && wrapper !== document.body) wrapper.style.display = "none";
			tile.style.display = "none";
		} else {
			if (wrapper && wrapper.style.display === "none") wrapper.style.display = "";
			if (tile.style.display === "none") tile.style.display = "";
		}
	}
}

function ensureFilterPopout() {
	const dialog = document.querySelector('[role="dialog"]');
	if (!dialog || dialog.querySelector("#qauto-filter-heading")) return;
	const mainDiv = dialog.children[1];
	if (!mainDiv) return;

	const submitWrapper = mainDiv.querySelector('[class*="submitWrapper"]');
	const lastHr = submitWrapper ? submitWrapper.previousElementSibling : null;
	const insertBeforeNode = lastHr || submitWrapper;
	if (!insertBeforeNode) return;

	const hr = document.createElement("hr");
	hr.className = "groupDivider__61c5c";
	hr.id = "qauto-filter-divider";

	const heading = document.createElement("div");
	heading.className = "text-sm/semibold_cf4812 popoutHeading__9047f";
	heading.id = "qauto-filter-heading";
	heading.setAttribute("data-text-variant", "text-sm/semibold");
	heading.style.cssText = "color: var(--text-subtle);";
	heading.textContent = T.filterHeading;

	const fieldset = document.createElement("fieldset");
	fieldset.className = "container__5a838";
	fieldset.id = "qauto-filter-fieldset";
	fieldset.setAttribute("role", "group");
	fieldset.setAttribute("data-layout", "vertical");
	fieldset.innerHTML = `
		<legend><span class="hiddenVisually_b18fe2"></span></legend>
		<div class="control__5a838">
			<div data-mana-component="checkbox-group" class="group__0a16d" role="group">
				<div data-mana-component="checkbox" class="checkboxOption__714a9 spacing__714a9" id="qauto-filter-row" role="checkbox" tabindex="0" style="cursor: pointer; user-select: none;">
					<div class="checkboxIndicator__714a9" aria-hidden="true">
						<svg class="checkmark__714a9" width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
							<circle class="dot__714a9" cx="10" cy="10" r="1.1" fill="currentColor"></circle>
						</svg>
						<svg class="checkStroke__714a9" aria-hidden="true" role="img" xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="none" viewBox="0 0 24 24">
							<path fill="currentColor" fill-rule="evenodd" d="M19.06 6.94a1.5 1.5 0 0 1 0 2.12l-8 8a1.5 1.5 0 0 1-2.12 0l-4-4a1.5 1.5 0 0 1 2.12-2.12L10 13.88l6.94-6.94a1.5 1.5 0 0 1 2.12 0Z" clip-rule="evenodd"></path>
						</svg>
					</div>
					<div data-align="stretch" data-justify="start" data-direction="vertical" data-wrap="false" data-full-width="true" class="stack_dbd263" style="gap: var(--space-4); padding: var(--space-0);">
						<span class="label__714a9">
							<div class="text-md/normal_cf4812" data-text-variant="text-md/normal" style="color: var(--text-strong);">${T.filterLabel}</div>
						</span>
					</div>
				</div>
			</div>
		</div>
	`;

	mainDiv.insertBefore(hr, insertBeforeNode);
	mainDiv.insertBefore(heading, insertBeforeNode);
	mainDiv.insertBefore(fieldset, insertBeforeNode);

	const row = fieldset.querySelector("#qauto-filter-row");
	const syncRow = () => {
		if (filterOnlyIncomplete) row.setAttribute("data-selected", "true");
		else row.removeAttribute("data-selected");
	};
	syncRow();

	row.onclick = e => {
		e.stopPropagation();
		e.preventDefault();
		filterOnlyIncomplete = !filterOnlyIncomplete;
		syncRow();
		applyTileVisibility();
	};

	const clearBtn = dialog.querySelector("button");
	if (clearBtn && !clearBtn._qautoClearHooked) {
		clearBtn._qautoClearHooked = true;
		clearBtn.addEventListener("click", () => {
			filterOnlyIncomplete = false;
			syncRow();
			applyTileVisibility();
		});
	}
}

async function confirmDialogs() {
	await sleep(700);
	for (const d of [...document.querySelectorAll('[role="dialog"]')]) {
		if (!isVisible(d)) continue;
		const ok = [...d.querySelectorAll("button")].find(b => isVisible(b) && CONFIRM_TEXTS.includes(buttonText(b)));
		if (ok) {
			ok.click();
			log(`✅ Dialog confirmed: "${buttonText(ok)}"`);
			await sleep(500);
		}
	}
}

function closePlayer() {
	// 1. Esc closes most players/modals
	document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
	// 2. fallback: a visible "Close" button in an overlay
	setTimeout(() => {
		const closers = [...document.querySelectorAll('[role="dialog"] button, button[aria-label]')]
			.filter(b => isVisible(b) && CLOSE_RE.test(b.getAttribute("aria-label") || ""));
		if (closers.length) closers[closers.length - 1].click();
	}, 300);
}

let uiBusy = false;
async function runUiAction(id, key, btn, cooldown, action, isSafe) {
	const owner = id || "__qauto_ui__";
	if (!questGate.acquire(owner)) return false;
	try {
		if (!clickOnce(key, btn, cooldown, isSafe)) return false;
		await action();
		return true;
	} finally {
		questGate.release(owner);
	}
}

/**
 * One UI pass: claim button, tile filter, filter popout, accept and watch actions.
 */
async function uiTick() {
	if (uiBusy) return;
	uiBusy = true;
	try {
	updateClaimButton();
	applyTileVisibility();
	ensureFilterPopout();
	const tiles = questTiles();
	const targets = tiles.length
		? tiles.map(t => ({ tile: t.tile, id: t.id }))
		: [{ tile: null, id: "" }]; // fallback: panel outside the grid (quest context only)

	for (const { tile, id } of targets) {
		const st = id ? questState(id) : null;
		const inTile = !!tile;

		// 1) Accept quests that are not enrolled yet (never desktop-only ones in a browser)
		if (st?.desktopOnly) continue;
		if (!st || !st.enrolled) {
			const btn = inTile
				? (tileButton(tile, ACCEPT_TEXTS[0]) || tileButton(tile, ACCEPT_TEXTS[1]) || tileButton(tile, ACCEPT_TEXTS[2]))
				: (contextButton(ACCEPT_TEXTS[0]) || contextButton(ACCEPT_TEXTS[1]) || contextButton(ACCEPT_TEXTS[2]));
			if (btn) await runUiAction(id, `acc-${id}`, btn, 10000, async () => {
				log(`✅ Quest accepted ${id || "?"}: "${buttonText(btn)}"`);
				flashTile(id || null, T.accepting);
				await confirmDialogs();
			});
		}

		// 2) "Watch"/"Resume": open, wait 1s, close (auto-enrolls and records real progress)
		const isWatch = !st || st.tasks.some(t => t === "WATCH_VIDEO" || t === "WATCH_VIDEO_ON_MOBILE");
		if ((!st || (!st.completed && !st.standardDone)) && isWatch) {
			const btn = inTile ? tileWatchButton(tile) : contextWatchButton();
			if (btn) await runUiAction(id, `watch-${id}`, btn, 60000, async () => {
				log(`👁️ Watch started (${buttonText(btn)}) — closing after 1s`);
				flashTile(id || null, T.watching);
				await sleep(1000);
				closePlayer();
				await sleep(800);
			}, () => canPress(btn) && isWatchLabel(buttonText(btn)));
		}

	}
	} finally {
		uiBusy = false;
	}
}

setInterval(() => uiTick().catch(e => log("ui err:", e.message)), 5000);
setInterval(() => {
	updateClaimButton();
	applyTileVisibility();
	ensureFilterPopout();
}, 2000);
document.addEventListener("click", () => setTimeout(ensureFilterPopout, 50));
ensureOutlineStyles();
updateClaimButton();
applyTileVisibility();
log("🖱️ UI automation active: accept / watch (1s then close) — every 5s");

// 1.5 Visual indicator: animated outline on the tile of the quest being processed
const QACTIVE_CLASS = "qauto-active";

function ensureOutlineStyles() {
	let style = document.getElementById("qauto-style");
	if (!style) {
		style = document.createElement("style");
		style.id = "qauto-style";
		document.head.appendChild(style);
	}
	style.textContent = `
		article[id^="quest-tile-"].qauto-active {
			position: relative;
		}
		/* ring: static box-shadow + opacity-only animation (compositor-friendly, no per-frame repaint) */
		article[id^="quest-tile-"].qauto-active::after {
			content: "";
			position: absolute;
			inset: 0;
			border-radius: 12px;
			box-shadow: inset 0 0 0 3px #5865F2;
			pointer-events: none;
			animation: qauto-ring 1.4s ease-in-out infinite;
		}
		@keyframes qauto-ring {
			0%, 100% { opacity: 1; }
			50% { opacity: 0.35; }
		}
		.qauto-badge {
			position: absolute;
			top: 10px;
			right: 10px;
			z-index: 10;
			background: rgba(88, 101, 242, 0.92);
			color: #fff;
			font-size: 12px;
			font-weight: 600;
			line-height: 1;
			padding: 6px 12px;
			border-radius: 999px;
			box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
			pointer-events: none;
		}
		@media (prefers-reduced-motion: reduce) {
			article[id^="quest-tile-"].qauto-active::after { animation: none; opacity: 1; }
		}
		/* Claim button in the filters bar */
		#qauto-claim-btn {
			display: inline-flex;
			align-items: center;
			gap: 6px;
			height: 32px;
			padding: 0 12px;
			border-radius: 8px;
			font-family: inherit;
			font-size: 14px;
			font-weight: 500;
			line-height: 1;
			border: none;
			user-select: none;
			box-sizing: border-box;
			transition: background 0.2s ease, transform 0.15s ease, opacity 0.2s ease, box-shadow 0.2s ease;
		}
		#qauto-claim-btn.qauto-claim-active {
			background: linear-gradient(135deg, #5865F2 0%, #7983f5 50%, #5865F2 100%);
			background-size: 200% 200%;
			color: #ffffff;
			cursor: pointer;
			animation: qauto-claim-shimmer 2.8s ease infinite, qauto-claim-pulse 2s ease-in-out infinite;
		}
		#qauto-claim-btn.qauto-claim-active:hover {
			filter: brightness(1.12);
			transform: translateY(-1px);
		}
		#qauto-claim-btn.qauto-claim-disabled {
			background: rgba(255, 255, 255, 0.08);
			color: #949ba4;
			cursor: not-allowed;
			opacity: 0.85;
			border: 1px solid rgba(255, 255, 255, 0.12);
		}
		@keyframes qauto-claim-shimmer {
			0% { background-position: 0% 50%; }
			50% { background-position: 100% 50%; }
			100% { background-position: 0% 50%; }
		}
		@keyframes qauto-claim-pulse {
			0%, 100% { box-shadow: 0 0 6px rgba(88, 101, 242, 0.4); }
			50% { box-shadow: 0 0 14px rgba(88, 101, 242, 0.85); }
		}
		@keyframes qauto-claim-shake {
			0%, 100% { transform: translateX(0); }
			25% { transform: translateX(-4px); }
			75% { transform: translateX(4px); }
		}
		#qauto-claim-btn.qauto-anim-shake {
			animation: qauto-claim-shake 0.25s ease-in-out !important;
		}
		@media (prefers-reduced-motion: reduce) {
			#qauto-claim-btn.qauto-claim-active { animation: none; box-shadow: 0 0 8px rgba(88, 101, 242, 0.6); }
		}
		/* Filter that shows only incomplete quests */
		body.qauto-filter-incomplete article[id^="quest-tile-"][data-qauto-completed="true"],
		body.qauto-filter-incomplete div:has(> article[id^="quest-tile-"][data-qauto-completed="true"]) {
			display: none !important;
		}
		/* Global banner: survives page changes (attached to body)
		   Slide-in/out from the right edge (symmetric), fade; done state = green with a pop */
		#qauto-indicator {
			position: fixed;
			right: 16px;
			bottom: 88px;
			z-index: 999999;
			display: flex;
			align-items: center;
			gap: 10px;
			box-sizing: border-box;
			background: rgba(30, 34, 52, 0.95);
			border: 1px solid #5865F2;
			border-radius: 12px;
			padding: 10px 14px;
			color: #fff;
			box-shadow: 0 4px 16px rgba(0, 0, 0, 0.45);
			width: 300px;
			max-width: 300px;
			pointer-events: none;
			transform: translateX(calc(100% + 32px));
			opacity: 0;
			transition: transform 340ms cubic-bezier(0.33, 1, 0.68, 1), opacity 220ms ease;
			will-change: transform, opacity;
		}
		#qauto-indicator.qauto-visible {
			transform: translateX(0);
			opacity: 1;
		}
		#qauto-indicator.qauto-done {
			border-color: #23a559;
			background: rgba(16, 58, 34, 0.95);
			transition: border-color 200ms ease, background 200ms ease,
				transform 340ms cubic-bezier(0.33, 1, 0.68, 1), opacity 220ms ease;
		}
		#qauto-indicator.qauto-done .qauto-dot {
			background: #23a559;
			animation: none;
		}
		#qauto-indicator .qauto-dot.qauto-dot-done {
			animation: qauto-pop 450ms cubic-bezier(0.34, 1.56, 0.64, 1);
		}
		@keyframes qauto-pop {
			0% { transform: scale(1); }
			40% { transform: scale(1.7); }
			100% { transform: scale(1); }
		}
		#qauto-indicator .qauto-dot {
			width: 10px;
			height: 10px;
			border-radius: 50%;
			background: #5865F2;
			flex-shrink: 0;
			animation: qauto-pulse-dot 1s ease-in-out infinite;
		}
		#qauto-indicator .qauto-label {
			font-size: 13px;
			font-weight: 600;
			line-height: 1.25;
		}
		#qauto-indicator .qauto-name {
			font-size: 12px;
			font-weight: 400;
			color: #b9bbbe;
			line-height: 1.25;
			margin-top: 2px;
		}
		@keyframes qauto-pulse-dot {
			0%, 100% { opacity: 1; transform: scale(1); }
			50% { opacity: 0.45; transform: scale(0.8); }
		}
		@media (prefers-reduced-motion: reduce) {
			#qauto-indicator { transition: opacity 200ms ease; transform: none; }
			#qauto-indicator .qauto-dot { animation: none; }
		}
	`;
	document.head.appendChild(style);
}

let activeTile = null; // { id, label } of the quest being processed (standard processor)
let markSerial = 0;
const ensureIndicator = () => {
	let el = document.getElementById("qauto-indicator");
	if (!el) {
		el = document.createElement("div");
		el.id = "qauto-indicator";
		el.innerHTML = `<span class="qauto-dot"></span><div><div class="qauto-label"></div><div class="qauto-name"></div></div>`;
		document.body.appendChild(el);
		void el.offsetWidth; // reflow: commits the initial (off-screen) state so the first slide-in really animates
	}
	return el;
};

// shows the banner in the "working" state (slides in from the right)
const showIndicator = (id, label) => {
	const ind = ensureIndicator();
	clearTimeout(completeIndicator._t); // annulla un eventuale auto-hide pendente del completamento precedente
	ind.classList.remove("qauto-done");
	ind.classList.add("qauto-visible");
	ind.querySelector(".qauto-dot").classList.remove("qauto-dot-done");
	ind.querySelector(".qauto-label").textContent = label || T.working;
	const q = id ? QuestsStore?.getQuest?.(id) : null;
	ind.querySelector(".qauto-name").textContent = q?.config?.messages?.questName ? `“${q.config.messages.questName}”` : "";
};

// hides the banner (slides out to the right)
const hideIndicator = () => {
	const ind = document.getElementById("qauto-indicator");
	if (ind) ind.classList.remove("qauto-visible");
};

// completion: green state with a pop, then it closes by itself
const completeIndicator = name => {
	const ind = ensureIndicator();
	ind.classList.add("qauto-done", "qauto-visible");
	ind.querySelector(".qauto-dot").classList.add("qauto-dot-done");
	ind.querySelector(".qauto-label").textContent = T.completed;
	ind.querySelector(".qauto-name").textContent = name ? `“${name}”` : "";
	clearTimeout(completeIndicator._t);
	completeIndicator._t = setTimeout(hideIndicator, 2200);
};

const markTile = (id, label) => {
	markSerial++;
	document.querySelectorAll(`article.${QACTIVE_CLASS}`).forEach(t => {
		t.classList.remove(QACTIVE_CLASS);
		t.querySelector(".qauto-badge")?.remove();
	});
	activeTile = id ? { id, label } : null;

	if (id) showIndicator(id, label);
	else hideIndicator();

	if (!id) return;
	const tile = document.getElementById(`quest-tile-${id}`);
	if (!tile) return;
	tile.classList.add(QACTIVE_CLASS);
	let badge = tile.querySelector(".qauto-badge");
	if (!badge) {
		badge = document.createElement("div");
		badge.className = "qauto-badge";
		tile.appendChild(badge);
	}
	badge.textContent = label || T.working;
};

// flash: temporary marking for UI actions (restores the processor state afterwards)
const flashTile = (id, label, ms = 2500) => {
	const prev = activeTile;
	markTile(id, label);
	const serial = markSerial;
	setTimeout(() => {
		if (markSerial === serial) markTile(prev ? prev.id : null, prev ? prev.label : null);
	}, ms);
};

// 2. Standard quests (WATCH_VIDEO, PLAY_ON_DESKTOP, STREAM_ON_DESKTOP, PLAY_ACTIVITY)
//    Dynamic queue: newly accepted quests (including those accepted by the UI automation) land here.
const standardQueue = [];
let standardBusy = false;

function scanStandardQuests() {
	const now = Date.now();
	const fresh = getPendingQuests().filter(q => !q._processed || (q._qautoRetryAt && now >= q._qautoRetryAt));
	for (const q of fresh) {
		q._processed = true;
		q._qautoRetryAt = 0;
		standardQueue.push(q);
	}
	// anti-stall watchdog: if the quest being processed does not advance for too long, skip it
	// (prevents a stuck overlay caused by a failed async branch or an undetected fake game)
	if (standardBusy && currentQuest) {
		const tc = currentQuest.config.taskConfig ?? currentQuest.config.taskConfigV2;
		const target = Object.values(tc.tasks)[0]?.target ?? 0;
		if (Date.now() - currentQuest._startedAt > target * 1000 + 3 * 60 * 1000) {
			log(`⚠️ Watchdog: ${currentQuest.config.messages.questName} is not advancing — moving on.`);
			finishQuest(currentQuest, false);
		}
	}
	if (standardQueue.length) pumpStandard();
}

let currentQuest = null;
const finishQuest = (quest, completed) => {
	if (quest._qautoFinished) return;
	quest._qautoFinished = true;
	standardFinishedIds.add(quest.id);
	quest._qautoCleanup?.();
	questGate.release(quest.id);
	if (currentQuest === quest) currentQuest = null;
	if (completed) {
		completeIndicator(quest.config.messages.questName);
		// let the green animation show, then restart the queue (or close if empty)
		setTimeout(() => { standardBusy = false; pumpStandard(); }, 2000);
	} else {
		standardBusy = false;
		pumpStandard();
	}
};

// 2.5 Activity missions (ACHIEVEMENT_IN_ACTIVITY): completion without playing.
//     Returns true (completed), false (failed) or "retry" (try again later).
let relayBase = null;
let relayProbedAt = 0;
let relayWarned = false;

/**
 * Looks for the local relay (quest-relay.js) on the loopback ports.
 * @param {boolean} [force] skip the 30s cache
 * @returns {Promise<string|null>} base URL of the relay, or null
 */
async function findRelay(force = false) {
	if (!force && relayBase && Date.now() - relayProbedAt < 30000) return relayBase;
	relayProbedAt = Date.now();
	for (const port of ACTIVITY_RELAY_PORTS) {
		try {
			const r = await withTimeout(fetch(`http://127.0.0.1:${port}/health`, { headers: { "X-Quest-Relay": "1" } }), 3000, "relay timeout");
			const j = await r.json();
			if (j?.name === "quest-relay") {
				relayBase = `http://127.0.0.1:${port}`;
				return relayBase;
			}
		} catch {}
	}
	relayBase = null;
	return null;
}

// GM_xmlhttpRequest (userscript) runs outside the page and bypasses Discord's CSP: preferred transport.
const gmXhr = () => (typeof GM_xmlhttpRequest === "function" ? GM_xmlhttpRequest
	: typeof W.GM_xmlhttpRequest === "function" ? W.GM_xmlhttpRequest : null);
const hasGmTransport = () => !!gmXhr();

// Transport towards discordsays.com: Discord's CSP blocks a direct fetch() (connect-src).
/**
 * POST to the activity backend. Discord's CSP blocks a direct fetch(), so the request goes
 * through GM_xmlhttpRequest (userscript) or the local relay (console).
 * @param {string} url https://{appId}.discordsays.com/.proxy/acf/...
 * @param {Record<string,string>} headers
 * @param {string} body JSON payload
 * @returns {Promise<{ok: boolean, status: number, body: string}>}
 */
async function discordsaysPost(url, headers, body) {
	const gm = gmXhr();
	if (gm) {
		return new Promise((resolve, reject) => {
			gm({
				method: "POST",
				url,
				headers,
				data: body,
				timeout: 20000,
				onload: r => resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, body: r.responseText }),
				onerror: () => reject(new Error("GM_xmlhttpRequest failed")),
				ontimeout: () => reject(new Error("GM_xmlhttpRequest timeout"))
			});
		});
	}
	const base = await findRelay();
	if (!base) {
		const e = new Error("relay locale non disponibile");
		e.relayMissing = true;
		throw e;
	}
	const r = await withTimeout(fetch(`${base}/proxy`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Quest-Relay": "1" },
		body: JSON.stringify({ url, headers, body })
	}), 25000, "relay timeout");
	return r.json();
}

const activityHeaders = (questId, token, referrer) => ({
	"Content-Type": "application/json",
	"X-Auth-Token": token,
	"X-Discord-Quest-ID": questId,
	"Referer": referrer
});

async function requestOAuthCode(appId, scope) {
	const res = await api.post({
		url: "/oauth2/authorize",
		query: { response_type: "code", client_id: appId, scope },
		body: {
			permissions: "0",
			authorize: true,
			integration_type: 1,
			location_context: { guild_id: "10000", channel_id: "10000", channel_type: 10000 }
		}
	});
	const location = res.body?.location;
	const code = location ? new URL(location).searchParams.get("code") : null;
	if (!code) throw new Error("no OAuth code in the /oauth2/authorize response");
	return code;
}

const listAppGrants = async appId =>
	((await api.get({ url: "/oauth2/tokens" })).body ?? []).filter(g => g.application?.id === appId);

/**
 * Completes an ACHIEVEMENT_IN_ACTIVITY quest without playing the activity.
 * @param {object} quest quest from the store
 * @param {object} task taskConfig.tasks.ACHIEVEMENT_IN_ACTIVITY
 * @returns {Promise<true|false|"retry">} true = completed, false = failed, "retry" = try again later
 */
async function runActivityQuest(quest, task) {
	const questId = quest.id;
	const name = quest.config?.messages?.questName ?? questId;
	const appId = task?.applications?.[0]?.id;
	const target = task?.target ?? 1;

	if (!ACTIVITY_BYPASS) {
		log(`⏭️ ${name}: activity bypass disabled (ACTIVITY_BYPASS = false)`);
		return false;
	}
	if (!appId) {
		log(`❌ ${name}: no application associated with the activity mission`);
		return false;
	}

	// 1) enroll via API (activity mission tiles show "Start mission", not "Accept")
	if (!QuestsStore.getQuest(questId)?.userStatus?.enrolledAt) {
		try {
			await api.post({ url: `/quests/${questId}/enroll`, body: { location: QUEST_CONTENT_HOME_DESKTOP } });
			log(`📝 ${name}: enrolled via API`);
		} catch (e) {
			log(`❌ ${name}: enrollment failed (${e?.status ?? ""} ${e?.message ?? e})`);
			return false;
		}
		for (let i = 0; i < 20 && !QuestsStore.getQuest(questId)?.userStatus?.enrolledAt; i++) await sleep(500);
		if (!QuestsStore.getQuest(questId)?.userStatus?.enrolledAt) {
			log(`❌ ${name}: enrollment not confirmed by the store`);
			return false;
		}
	}

	// 2) is a transport available?
	if (!hasGmTransport() && !(await findRelay())) {
		if (!relayWarned) {
			relayWarned = true;
			log(`⚠️ ${name}: no relay on 127.0.0.1:${ACTIVITY_RELAY_PORTS.join(" / ")} — run \`node quest-relay.js\` (see README.md) or install the script as a userscript. The quest stays pending.`);
		}
		return "retry";
	}

	// 3) OAuth authorization + activity token + progress (minimal scope first, then the full one)
	let preGrants = [];
	try {
		preGrants = await listAppGrants(appId);
	} catch (e) {
		log(`❌ ${name}: could not read the OAuth grants (${e?.message ?? e})`);
		return false;
	}
	const preIds = new Set(preGrants.map(g => g.id));
	const hadGrant = preIds.size > 0;

	let lastErr = null;
	let sent = false;
	let authorized = false;
	for (const scope of ACTIVITY_SCOPES) {
		if (quest._qautoFinished) return false;
		try {
			const code = await requestOAuthCode(appId, scope);
			authorized = true;
			const referrer = `https://${appId}.discordsays.com/`;

			const auth = await discordsaysPost(
				`https://${appId}.discordsays.com/.proxy/acf/authorize`,
				activityHeaders(questId, "", referrer),
				JSON.stringify({ code })
			);
			if (!auth.ok) throw new Error(`activity authorize ${auth.status}: ${(auth.body || "").slice(0, 140)}`);
			let token = null;
			try { token = JSON.parse(auth.body)?.token; } catch {}
			if (!token) throw new Error("activity token missing");

			await sleep(1200);
			const prog = await discordsaysPost(
				`https://${appId}.discordsays.com/.proxy/acf/quest/progress`,
				activityHeaders(questId, token, referrer),
				JSON.stringify({ progress: target, quest_id: questId })
			);
			if (!prog.ok) throw new Error(`progress ${prog.status}: ${(prog.body || "").slice(0, 180)}`);

			log(`🎮 ${name}: progress ${target}/${target} accepted by the activity (scope "${scope}")`);
			sent = true;
			lastErr = null;
			break;
		} catch (e) {
			lastErr = e;
			log(`… ${name}: attempt with scope "${scope}" failed (${e?.message ?? e})`);
			if (/Env data not found/i.test(String(e?.message ?? ""))) {
				log(`⚠️ ${name}: the server did not receive the activity Referer header — typical of a userscript manager that strips it. Pasted in the console, the script needs the local relay.`);
			}
			if (e?.relayMissing || /not enrolled/i.test(String(e?.message ?? ""))) break;
		}
	}
	if (lastErr?.relayMissing) return "retry";

	// 4) confirmation from the client (gateway event)
	let done = false;
	if (sent) {
		for (let i = 0; i < 30 && !done; i++) {
			done = !!QuestsStore.getQuest(questId)?.userStatus?.completedAt;
			if (!done) await sleep(500);
		}
	}

	// 5) revoke the grants created by this flow (only if the app did not already have one:
	//    Discord merges requested scopes into existing grants, so revoking would remove yours too)
	if (authorized) {
		try {
			const now = await listAppGrants(appId);
			const created = now.filter(g => !preIds.has(g.id));
			if (!hadGrant) {
				for (const g of created) {
					await api.del({ url: `/oauth2/tokens/${g.id}` });
					log(`🧹 ${name}: OAuth grant revoked`);
				}
			} else if (created.length) {
				const before = new Set(preGrants.flatMap(g => g.scopes ?? []));
				const added = [...new Set(created.flatMap(g => g.scopes ?? []).filter(s => !before.has(s)))];
				log(`ℹ️ ${name}: the app already had a grant, leaving it alone${added.length ? ` (scopes added: ${added.join(", ")})` : ""}`);
			}
		} catch (e) {
			log(`⚠️ ${name}: OAuth cleanup failed (${e?.message ?? e})`);
		}
	}

	if (!sent) {
		log(`❌ ${name}: activity completion failed`);
		return false;
	}
	if (!done) {
		log(`⚠️ ${name}: progress sent but the client has not confirmed the completion yet`);
		quest._qautoRetries = (quest._qautoRetries || 0) + 1;
		return quest._qautoRetries <= 3 ? "retry" : false;
	}
	return true;
}

/**
 * Runs the next quest of the queue (one at a time, guarded by the quest gate).
 */
function pumpStandard() {
	if (standardBusy) return;
	let quest;
	do { quest = standardQueue.shift(); } while (quest?._qautoFinished || standardFinishedIds.has(quest?.id));
	if (!quest) { markTile(null); return; }
	if (!questGate.acquire(quest.id)) {
		standardQueue.unshift(quest);
		return;
	}
	standardBusy = true;
	currentQuest = quest;
	quest._startedAt = Date.now();

	const pid = Math.floor(Math.random() * 30000) + 1000;
	const questName = quest.config.messages.questName;
	const taskConfig = quest.config.taskConfig ?? quest.config.taskConfigV2;

	// activity missions: module 2.5 (one at a time, same gate as the others)
	if (isActivityOnly(quest)) {
		markTile(quest.id, `${T.working}: ${ACTIVITY_TASK}`);
		runActivityQuest(quest, taskConfig.tasks[ACTIVITY_TASK]).then(result => {
			if (result === "retry") {
				quest._qautoRetryAt = Date.now() + 60000;
				standardBusy = false;
				currentQuest = null;
				questGate.release(quest.id);
				markTile(null);
				return;
			}
			finishQuest(quest, result === true);
		}).catch(e => {
			log(`❌ Activity quest error (${questName}): ${e?.message ?? e}`);
			finishQuest(quest, false);
		});
		return;
	}

	const taskName = supportedTasks.find(x => x !== ACTIVITY_TASK && taskConfig.tasks[x] != null);
	if (!taskName) return finishQuest(quest, false);

	markTile(quest.id, `${T.working}: ${taskName}`);

	const taskData = taskConfig.tasks[taskName];
	const secondsNeeded = taskData.target;
	let secondsDone = quest.userStatus?.progress?.[taskName]?.value ?? 0;

	if (taskName === "WATCH_VIDEO" || taskName === "WATCH_VIDEO_ON_MOBILE") {
		const speed = 7;
		let completed = false;
		let fn = async () => {
			try {
				while (!quest._qautoFinished) {
					const remaining = Math.min(speed, secondsNeeded - secondsDone);
					await new Promise(resolve => setTimeout(resolve, remaining * 1000));
					if (quest._qautoFinished) return;

					const timestamp = secondsDone + speed;
					let res;
					try {
						res = await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: Math.min(secondsNeeded, timestamp + Math.random()) } });
					} catch (e) {
						log(`video-progress err: ${e.message}`);
						await new Promise(resolve => setTimeout(resolve, 5000));
						continue;
					}
					completed = res.body?.completed_at != null;
					secondsDone = Math.min(secondsNeeded, timestamp);

					if (timestamp >= secondsNeeded) break;
				}
				if (quest._qautoFinished) return;
				if (!completed) {
					try {
						await api.post({ url: `/quests/${quest.id}/video-progress`, body: { timestamp: secondsNeeded } });
					} catch (e) {}
				}
				log(`Quest completed! ${questName}`);
				finishQuest(quest, true);
			} catch (e) {
				log(`❌ Video spoof error (${questName}): ${e.message}`);
				finishQuest(quest, false);
			}
		};
		fn();
		log(`Spoofing video for ${questName}.`);
	} else if (taskName === "PLAY_ON_DESKTOP") {
		const applicationId = taskData.applications[0].id;
		if (!isApp) {
			log("This no longer works in the browser for non-video quests. Use the Discord desktop app to complete the", questName, "quest!");
			finishQuest(quest, false);
		} else {
			api.get({ url: `/applications/public?application_ids=${applicationId}` }).then(res => {
				if (quest._qautoFinished) return;
				const appData = res.body[0];
				const exeName = appData.executables?.find(x => x.os === "win32")?.name?.replace(">", "") ?? appData.name.replace(/[\/\\:*?"<>|]/g, "");

				const fakeGame = {
					cmdLine: `C:\\Program Files\\${appData.name}\\${exeName}`,
					exeName,
					exePath: `c:/program files/${appData.name.toLowerCase()}/${exeName}`,
					hidden: false,
					isLauncher: false,
					id: applicationId,
					name: appData.name,
					pid: pid,
					pidPath: [pid],
					processName: appData.name,
					start: Date.now(),
				};
				const realGames = RunningGameStore.getRunningGames();
				const fakeGames = [fakeGame];
				const realGetRunningGames = RunningGameStore.getRunningGames;
				const realGetGameForPID = RunningGameStore.getGameForPID;
				let fn;
				quest._qautoCleanup = () => {
					RunningGameStore.getRunningGames = realGetRunningGames;
					RunningGameStore.getGameForPID = realGetGameForPID;
					FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
					FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: [], games: fakeGames });
				};
				RunningGameStore.getRunningGames = () => fakeGames;
				RunningGameStore.getGameForPID = (pid) => fakeGames.find(x => x.pid === pid);
				FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: realGames, added: [fakeGame], games: fakeGames });

				fn = data => {
					if (quest._qautoFinished) return;
					let progress = quest.config.configVersion === 1 ? data.userStatus.streamProgressSeconds : Math.floor(data.userStatus.progress.PLAY_ON_DESKTOP.value);
					log(`Quest progress: ${progress}/${secondsNeeded}`);

					if (progress >= secondsNeeded) {
						log("Quest completed!");
						RunningGameStore.getRunningGames = realGetRunningGames;
						RunningGameStore.getGameForPID = realGetGameForPID;
						FluxDispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [fakeGame], added: [], games: fakeGames });
						FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
						finishQuest(quest, true);
					}
				};
				FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
				log(`Spoofed your game to ${appData.name}. Wait for ${Math.ceil((secondsNeeded - secondsDone) / 60)} more minutes.`);
			}).catch(e => {
				log(`❌ Fake game error (${questName}): ${e.message}`);
				finishQuest(quest, false);
			});
		}
	} else if (taskName === "STREAM_ON_DESKTOP") {
		const applicationId = taskData.applications[0].id;
		if (!isApp) {
			log("This no longer works in the browser for non-video quests. Use the Discord desktop app to complete the", questName, "quest!");
			finishQuest(quest, false);
		} else {
			let realFunc = ApplicationStreamingStore.getStreamerActiveStreamMetadata;
			let fn;
			quest._qautoCleanup = () => {
				ApplicationStreamingStore.getStreamerActiveStreamMetadata = realFunc;
				FluxDispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
			};
			ApplicationStreamingStore.getStreamerActiveStreamMetadata = () => ({
				id: applicationId,
				pid,
				sourceName: null
			});

			fn = data => {
				try {
					let progress = quest.config.configVersion === 1 ? data.userStatus.streamProgressSeconds : Math.floor(data.userStatus.progress.STREAM_ON_DESKTOP.value);
					log(`Quest progress: ${progress}/${secondsNeeded}`);

					if (progress >= secondsNeeded) {
						log("Quest completed!");
						finishQuest(quest, true);
					}
				} catch (e) {
					log(`❌ STREAM_ON_DESKTOP error (${questName}): ${e.message}`);
					finishQuest(quest, false);
				}
			};
			FluxDispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", fn);
			log(`Spoofed your stream to the target game. Stream any window in vc for ${Math.ceil((secondsNeeded - secondsDone) / 60)} more minutes.`);
			log("Remember that you need at least 1 other person to be in the vc!");
		}
	}
}

scanStandardQuests();
setInterval(scanStandardQuests, 4000);
log("📡 Standard quest scan active — newly accepted quests are processed every 4s");

// 3. Periodic status log: what is pending and why (avoids the "is it dead?" effect)
/**
 * Prints what is pending and why, so a quiet console does not look like a dead script.
 */
function logStatus() {
	const skipped = [...(QuestsStore?.quests?.values?.() ?? [])]
		.filter(q => !q.userStatus?.completedAt && new Date(q.config?.expiresAt).getTime() > Date.now() && isDesktopOnly(q));
	if (skipped.length) {
		log(`⏭️ Skipped, desktop app only (${skipped.length}): ${skipped.map(q => q.config.messages.questName).join(" · ")}`);
	}
	const pending = getPendingQuests();
	if (!pending.length) {
		log("⏳ Nothing pending — everything is completed or expired. Waiting for new quests.");
		return;
	}
	const reasons = pending.map(q => {
		const tasks = taskNamesOf(q);
		const name = q.config.messages.questName;
		if (tasks.includes(ACTIVITY_TASK)) {
			const transport = hasGmTransport() || relayBase ? "" : " — relay required";
			return `${name} (activity mission${transport})`;
		}
		if (tasks.includes("PLAY_ACTIVITY")) {
			return `${name} (PLAY_ACTIVITY — not automated)`;
		}
		if (tasks.some(t => t === "PLAY_ON_DESKTOP" || t === "STREAM_ON_DESKTOP")) {
			return `${name} (${isApp ? "desktop: processing…" : "needs the DESKTOP APP"})`;
		}
		return `${name} (${tasks.join(",")})`;
	});
	log(`⏳ Pending (${pending.length}): ${reasons.join(" · ")}`);
}
setTimeout(logStatus, 8000);
setInterval(logStatus, 60000);

// Exposed for manual control from the console: __qauto.markTile(id, label), __qauto.flashTile(...), __qauto.completeIndicator(...), __qauto.logStatus()
W.__qauto = { markTile, flashTile, completeIndicator, finishQuest, logStatus, getQuests: getPendingQuests, uiTick, scanStandardQuests, updateClaimButton, onClaimClick, getClaimableQuests, findFirstClaimable, applyTileVisibility, ensureFilterPopout, runActivityQuest, findRelay };
W.__qauto.debug = { isDesktopOnly, isWatchLabel, isExternalCtaLabel, canPress, WATCH_WITH_TIME_RE, EXTERNAL_CTA_RE };

if (ACTIVITY_BYPASS) {
	findRelay(true).then(base => {
		log(hasGmTransport()
			? "🎮 Activity missions: bypass enabled — GM_xmlhttpRequest transport (no relay needed)"
			: base
				? `🎮 Activity missions: bypass enabled — relay ${base}`
				: `🎮 Activity missions: bypass enabled but no relay on 127.0.0.1:${ACTIVITY_RELAY_PORTS.join(" / ")} (run \`node quest-relay.js\` or install the script as a userscript)`);
	});
} else {
	log("🎮 Activity missions: bypass disabled (ACTIVITY_BYPASS = false)");
}
}; // end of boot

// Boot: starts immediately in the console; as a userscript it retries until the Discord client is ready.
let bootTries = 0;
const bootWhenReady = () => {
	try {
		boot();
	} catch (e) {
		const msg = String(e?.message ?? e);
		if (msg.includes("__NOT_READY__")) {
			// dense for the first minute (SPA loading), then slower: this also covers people who log in later
			bootTries++;
			setTimeout(bootWhenReady, bootTries <= 30 ? 2000 : 10000);
			return;
		}
		throw e;
	}
};
bootWhenReady();
