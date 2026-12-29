// Private disposable fixture keys only. Never load production secrets for a preview.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = privateKey.export({ format: "jwk" });
const pub = Buffer.concat([
	Buffer.of(4),
	Buffer.from(jwk.x, "base64url"),
	Buffer.from(jwk.y, "base64url"),
]);
const entries = {
	JWT_SECRET: randomBytes(64).toString("base64"),
	BELL_VAPID_PUBLIC: pub.toString("base64url"),
	BELL_VAPID_PRIVATE: jwk.d,
};
writeFileSync(
	".dev.vars",
	Object.entries(entries)
		.map(([k, v]) => k + "=" + v)
		.join("\n") + "\n",
	{ mode: 0o600, flag: "wx" },
);
