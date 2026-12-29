import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";
import { randomBytes, generateKeyPairSync } from "node:crypto";
const jwk = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({
	format: "jwk",
});
if (!jwk.x || !jwk.y || !jwk.d) {
	throw new Error("Missing test key");
}
const privateKey = jwk.d;
const pub = Buffer.concat([
	Buffer.of(4),
	Buffer.from(jwk.x, "base64url"),
	Buffer.from(jwk.y, "base64url"),
]);
export default defineConfig({
	plugins: [
		cloudflareTest(async () => ({
			config: true,
			remoteBindings: false,
			miniflare: {
				bindings: {
					MIGRATIONS: await readD1Migrations("./migrations"),
					JWT_SECRET: randomBytes(64).toString("base64"),
					BELL_VAPID_PUBLIC: pub.toString("base64url"),
					BELL_VAPID_PRIVATE: privateKey,
					FRONTEND_ORIGIN: "http://127.0.0.1:4173",
				},
			},
		})),
	],
	test: { testTimeout: 15_000 },
});
