// Generate only a separate Vercel preview directory. The real Vercel root stays unchanged.
import { mkdirSync, readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
const project = fileURLToPath(new URL("../../", import.meta.url));
export const preview = resolve(project, "cloudflare", ".preview");
export const local = "http://127.0.0.1:8080";
const backend = process.env.CHAT_API_ORIGIN ?? local;
if (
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
	throw new Error("Refusing to generate a preview with a live Railway URL.");
}
mkdirSync(target, { recursive: true });
for (const asset of assets) {
	if (asset === "chat.js") {
		writeFileSync(join(target, asset), patched);
	} else {
		copyFileSync(join(src, asset), join(target, asset));
	}
}
writeFileSync(join(preview, "vercel.json"), JSON.stringify(config, null, 2) + "\n");
