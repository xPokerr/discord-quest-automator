// Quest relay: forwards the two discordsays.com calls that Discord's CSP blocks from the page.
// Binds to loopback only, accepts only the Discord web origins, only POSTs to the two
// achievement endpoints of a numeric <appId>.discordsays.com host. Never logs tokens/tickets.
const http = require("http");

const PORT = Number(process.env.QUEST_RELAY_PORT || 43210);
const HOST_RE = /^\d+\.discordsays\.com$/;
const PATH_ALLOW = new Set(["/.proxy/acf/authorize", "/.proxy/acf/quest/progress"]);
const ORIGIN_ALLOW = new Set([
	"https://discord.com",
	"https://ptb.discord.com",
	"https://canary.discord.com"
]);

const readBody = req => new Promise((resolve, reject) => {
	const chunks = [];
	req.on("data", c => {
		chunks.push(c);
		if (chunks.reduce((n, c) => n + c.length, 0) > 256 * 1024) reject(new Error("body too large"));
	});
	req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
	req.on("error", reject);
});

const server = http.createServer(async (req, res) => {
	const origin = req.headers.origin;
	const cors = () => {
		res.setHeader("Access-Control-Allow-Origin", ORIGIN_ALLOW.has(origin) ? origin : "null");
		res.setHeader("Vary", "Origin");
		res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
		res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Quest-Relay");
		res.setHeader("Access-Control-Allow-Private-Network", "true");
		res.setHeader("Cache-Control", "no-store");
	};
	const json = (status, obj) => {
		cors();
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(obj));
	};

	const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

	if (req.method === "OPTIONS") {
		cors();
		res.writeHead(204);
		return res.end();
	}

	if (req.method === "GET" && url.pathname === "/health") {
		return json(200, { name: "quest-relay", version: 1 });
	}

	if (req.method !== "POST" || url.pathname !== "/proxy") return json(404, { error: "not found" });
	if (req.headers["x-quest-relay"] !== "1") return json(403, { error: "missing X-Quest-Relay" });
	if (!ORIGIN_ALLOW.has(origin)) return json(403, { error: "origin not allowed" });

	let payload;
	try {
		payload = JSON.parse(await readBody(req));
	} catch (e) {
		return json(400, { error: "bad json: " + e.message });
	}

	let target;
	try {
		target = new URL(payload.url);
	} catch {
		return json(400, { error: "bad url" });
	}
	if (target.protocol !== "https:" || !HOST_RE.test(target.hostname) || !PATH_ALLOW.has(target.pathname)) {
		return json(400, { error: "target not allowed" });
	}

	const headers = {};
	for (const k of ["Content-Type", "X-Auth-Token", "X-Discord-Quest-ID", "Referer"]) {
		if (typeof payload.headers?.[k] === "string") headers[k] = payload.headers[k];
	}

	try {
		const r = await fetch(target.toString(), {
			method: "POST",
			headers,
			body: typeof payload.body === "string" ? payload.body : JSON.stringify(payload.body ?? {}),
			redirect: "error"
		});
		const text = await r.text();
		console.log(`[relay] POST ${target.hostname}${target.pathname} -> ${r.status}`);
		return json(200, { ok: r.ok, status: r.status, body: text });
	} catch (e) {
		console.log(`[relay] POST ${target.hostname}${target.pathname} -> ERR ${e.message}`);
		return json(200, { ok: false, status: 0, body: JSON.stringify({ error: e.message }) });
	}
});

server.listen(PORT, "127.0.0.1", () => {
	console.log(`quest-relay listening on http://127.0.0.1:${PORT}`);
});
