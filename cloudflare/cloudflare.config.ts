import process from "node:process";
import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Only isolated preview resources. No production account ID, routes or credentials.
export default defineConfig({
	worker: {
		name: "connectchat-preview",
		compatibilityDate: "2026-12-17",
		entrypoint,
		triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
		// Keep this preview private until a separate frontend is ready.
		workersDev: false,
		previewUrls: false,
		observability: { enabled: false },
		exports: {
			Inbox: exports.durableObject({ storage: "sqlite" }),
			Passwords: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			DB: bindings.d1({ name: "connectchat-preview-db", id: process.env.CHAT_D1_ID || undefined }),
			MEDIA: bindings.r2({ name: "connectchat-preview-media" }),
			LOGIN_LIMIT: bindings.rateLimit({ namespace: "47123", simple: { limit: 20, period: 60 } }),
			FRONTEND_ORIGIN: bindings.text(process.env.CHAT_FRONTEND_ORIGIN || "http://127.0.0.1:4173"),
			JWT_SECRET: bindings.secret(),
			BELL_VAPID_PUBLIC: bindings.secret(),
			BELL_VAPID_PRIVATE: bindings.secret(),
		},
	},
});
