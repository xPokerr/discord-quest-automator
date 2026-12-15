/**
 * Regression tests for the click matchers.
 *
 * The bug these tests exist for: quest tiles can show an external call-to-action next to the real
 * button ("Guarda ora" -> a publisher site, "Guarda 59 s" -> the video player). Matching a watch
 * button by prefix clicked the CTA and opened the site in the default browser, on a loop.
 *
 * The matched logic lives inside the userscript, so the block between the @testable markers is
 * extracted and evaluated here instead of being duplicated.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const SOURCE = new URL("../discord-quest-automation.user.js", import.meta.url);
const raw = await readFile(SOURCE, "utf8");
const start = raw.indexOf("@testable-start");
const end = raw.indexOf("@testable-end");
assert.ok(start > 0 && end > start, "testable block not found in the userscript");

const block = raw.slice(raw.indexOf("*/", start) + 2, raw.lastIndexOf("/*", end));
const { isWatchLabel, isExternalCtaLabel, WATCH_WITH_TIME_RE } = new Function(`${block}
	return { isWatchLabel, isExternalCtaLabel, WATCH_WITH_TIME_RE };`)();

const VIDEO_BUTTONS = [
	"Guarda",
	"Riprendi",
	"Watch",
	"Resume",
	"Guarda 59 s",
	"Guarda 1m",
	"Guarda 1 min",
	"Guarda 2 minuti",
	"Riprendi 1:30",
	"Watch 1m",
	"Watch 1h",
	"Riprendi 12 s",
	"Guarda 5 s",
	"Watch 30s",
	"Watch 30 sec",
	"watch 9 seconds",
	"Resume 5 s",
	"Guarda 5 secondi",
	"  Guarda   59   s  ",
	"Guarda 59 S",
	"Guarda\n59 s",
	"Guarda 59" // some clients omit the unit
];

const NOT_VIDEO_BUTTONS = [
	"Guarda ora",
	"Guarda ora gratis",
	"Gioca ora",
	"Gioca ora gratis",
	"Aggiungi alla wishlist ora",
	"Acquista ora",
	"Watch now",
	"Watch trailer",
	"Play now",
	"Scopri di più",
	"Learn more",
	"Installa",
	"Install",
	"Scarica",
	"Download",
	"Registrati",
	"Sign up",
	"Visualizza la ricompensa",
	"View reward",
	"Avvia missione",
	"Start mission",
	"Avvia gioco",
	"Riscatta ricompensa",
	"Claim reward",
	"Accetta missione",
	"Accetta e gioca",
	"Accept and play",
	"",
	"   ",
	"Guarda qualcosa"
];

test("recognises the quest's own video button", () => {
	for (const label of VIDEO_BUTTONS) assert.equal(isWatchLabel(label), true, `expected watch: ${JSON.stringify(label)}`);
});

test("never treats an external call-to-action as a video button", () => {
	for (const label of NOT_VIDEO_BUTTONS) assert.equal(isWatchLabel(label), false, `expected NOT watch: ${JSON.stringify(label)}`);
});

test("survives missing input", () => {
	for (const value of [null, undefined]) assert.equal(isWatchLabel(value), false);
	assert.equal(WATCH_WITH_TIME_RE.test(undefined), false);
});

test("flags labels that lead outside Discord", () => {
	for (const label of ["Guarda ora", "Gioca ora gratis", "Watch now", "Aggiungi alla wishlist ora", "Acquista ora", "Scopri di più"])
		assert.equal(isExternalCtaLabel(label), true, `expected external: ${label}`);
});

test("accept and claim labels are not mistaken for external links", () => {
	// "gioca"/"play" are legitimate in accept labels, so they must not be treated as CTAs
	for (const label of ["Accetta e gioca", "Accept and play", "Accetta missione", "Accept quest", "Riscatta ricompensa", "Claim reward", "Guarda 59 s"])
		assert.equal(isExternalCtaLabel(label), false, `expected internal: ${label}`);
});

test("the duration pattern is anchored (no partial matches)", () => {
	assert.equal(WATCH_WITH_TIME_RE.test("Guarda 59 s poi altro"), false);
	assert.equal(WATCH_WITH_TIME_RE.test("Guarda 59 s"), true);
});
