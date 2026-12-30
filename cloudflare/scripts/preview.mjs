// Generate separate static directories. Never change the source frontend or publish from this script.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
const project = fileURLToPath(new URL("../../", import.meta.url));
const release = process.argv[2] === "--release";
export const preview = resolve(project, "cloudflare", release ? ".release" : ".preview");
export const local = "http://127.0.0.1:8080";
const backend = process.env.CHAT_API_ORIGIN ?? local;
if (release) {
	if (!/^https:\/\/connectchat-api\.[a-z0-9-]+\.workers\.dev$/.test(backend)) {
		throw new Error("A release needs the dedicated Connect Chat API origin.");
	}
} else if (
	backend !== local &&
	!/^https:\/\/connectchat-preview\.[a-z0-9-]+\.workers\.dev$/.test(backend)
) {
	throw new Error("Use the isolated preview Worker origin only.");
}
export const assets = [
	"index.html",
	"chat.js",
	"bell.js",
	"bell-preferences.js",
	"bell-sw.js",
	"conversation.css",
	"landing.css",
	"logo.svg",
	"manifest.webmanifest",
];
const src = join(project, "public");
const target = join(preview, "public");
const original = readFileSync(join(src, "chat.js"), "utf8");
const config = JSON.parse(readFileSync(join(project, "vercel.json"), "utf8"));
const route = config.rewrites.find((r) => r.source === "/auth/session/:action");
if (!route || !original.includes("+'/ws-native',") || !/^const API_BASE = .+;$/m.test(original)) {
	throw new Error("Preview client no longer matches the source. Check the endpoints.");
}
route.destination = backend + "/auth/session/:action";
const patched = original
	.replace(/^const API_BASE = .+;$/m, "const API_BASE = " + JSON.stringify(backend) + ";")
	.replace("+'/ws-native',", "+'/ws-native?as='+encodeURIComponent(state.me),");
if (/railway\.app/i.test(patched + JSON.stringify(config))) {
	throw new Error("Refusing to generate a frontend with a live Railway URL.");
}
mkdirSync(target, { recursive: true });
for (const asset of assets) {
	if (asset === "chat.js") {
		writeFileSync(join(target, asset), patched);
	} else if (asset === "index.html" && release) {
		const html = readFileSync(join(src, asset), "utf8");
		const next = html.replace(
			/\/chat\.js\?v=\d+/,
			"/chat.js?v=cf-" + createHash("sha256").update(patched).digest("hex").slice(0, 12),
		);
		if (next === html) {
			throw new Error("Check frontend script version.");
		}
		const script = next.match(/\/chat\.js\?v=cf-[a-f0-9]{12}/)?.[0];
		if (!script) {
			throw new Error("Missing release script");
		}
		const hints = `<link rel="preconnect" href="${backend}" crossorigin>\n<link rel="preload" href="${script}" as="script">`;
		writeFileSync(join(target, asset), next.replace("<head>", "<head>\n" + hints));
	} else {
		copyFileSync(join(src, asset), join(target, asset));
	}
}
writeFileSync(join(preview, "vercel.json"), JSON.stringify(config, null, 2) + "\n");
