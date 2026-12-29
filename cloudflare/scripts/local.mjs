// Local loopback only. Remote IDs and remote APIs are never used here.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { extname, join } from "node:path";
import process from "node:process";
import { assets, preview, local } from "./preview.mjs";
if (process.env.CHAT_API_ORIGIN && process.env.CHAT_API_ORIGIN !== local) {
	throw new Error("Remove CHAT_API_ORIGIN before local development.");
}
const env = {
	...process.env,
	CHAT_FRONTEND_ORIGIN: "http://127.0.0.1:4173",
	CHAT_D1_ID: "00000000-0000-4000-8000-000000000001",
};
if (!existsSync(".dev.vars")) {
	await import("./local-secrets.mjs");
}
execFileSync("cf", ["d1", "migrations", "apply", env.CHAT_D1_ID, "--local"], {
	env,
	stdio: ["ignore", "inherit", "inherit"],
});
const files = new Map(
	assets.map((name) => ["/" + name, readFileSync(join(preview, "public", name))]),
);
const routes = new Set(["/", "/auth", "/chat", "/register"]);
const types = new Map([
	[".html", "text/html; charset=utf-8"],
	[".js", "text/javascript; charset=utf-8"],
	[".css", "text/css; charset=utf-8"],
	[".webmanifest", "application/manifest+json"],
	[".svg", "image/svg+xml"],
]);
const server = createServer((req, res) => {
	const path = req.url?.split("?")[0];
	const file = routes.has(path) ? "/index.html" : path;
	if (
		req.headers.host !== "127.0.0.1:4173" ||
		!files.has(file) ||
		!["GET", "HEAD"].includes(req.method)
	) {
		res.writeHead(404).end();
		return;
	}
	res
		.writeHead(200, {
			"Content-Type": types.get(extname(file)),
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			"X-Frame-Options": "DENY",
		})
		.end(files.get(file));
});
server.listen(4173, "127.0.0.1", () => {
	process.stdout.write("Local preview at http://127.0.0.1:4173/chat\n");
	const worker = spawn(
		"cf",
		["dev", "--", "--host", "127.0.0.1", "--port", "8080", "--strictPort"],
		{ env, stdio: "inherit" },
	);
	for (const signal of ["SIGINT", "SIGTERM"]) {
		process.once(signal, () => worker.kill(signal));
	}
	worker.on("exit", (code) => {
		server.close();
		process.exitCode = code ?? 0;
	});
});
