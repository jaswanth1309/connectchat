"""Code-only Cloudflare release. No database, R2, routes or trigger mutations."""
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path("release-bundle")
BASE = pathlib.Path("ci/release-request.json")
EXPECTED_BINDINGS = {
    "DB": "d1", "MEDIA": "r2_bucket", "LOGIN_LIMIT": "ratelimit",
    "FRONTEND_ORIGIN": "plain_text", "JWT_SECRET": "secret_text",
    "BELL_VAPID_PUBLIC": "secret_text", "BELL_VAPID_PRIVATE": "secret_text"
}
SHA = re.compile(r"^[0-9a-f]{40}$")
UUID = re.compile(r"^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$")


def require(value, message):
    if not value:
        raise RuntimeError(message)


def get_metadata(request, live, config):
    """Refuse an unexpected configuration instead of guessing production resources."""
    require(config["name"] == "connectchat-preview", "Unexpected build target")
    require(config["manifest"] == {"type": "partial", "mainModule": "index.js", "modules": {}},
            "Build no longer has the expected single Worker module")
    require(set(config["env"]) == set(EXPECTED_BINDINGS), "Source binding change needs separate review")
    require(config["exports"] == {
        "Inbox": {"type": "durable-object", "storage": "sqlite"},
        "Passwords": {"type": "durable-object", "storage": "sqlite"}
    }, "Source Durable Object change needs separate review")
    resources = live["resources"]
    runtime = resources["script_runtime"]
    bindings = resources["bindings"]
    actual = {b["name"]: b["type"] for b in bindings}
    # An unexpected extra binding can be a new feature; stop, never discard it.
    require(actual == EXPECTED_BINDINGS, "Live binding names/types differ; review before release")
    require(runtime.get("compatibility_date") == config["compatibilityDate"], "Runtime date differs")
    require(not runtime.get("compatibility_flags"), "Runtime flags differ; review before release")
    require(runtime.get("usage_model", "standard") == "standard", "Unexpected usage model")
    require(not runtime.get("limits"), "Custom runtime limits need separate review")
    exports = runtime.get("exports", {})
    # Cloudflare returns durable-object exports with lifecycle data. Keep storage unchanged.
    require(set(exports) == set(config["exports"]), "Live named exports differ; review before release")
    for name, definition in exports.items():
        require(definition.get("storage") == "sqlite" and definition.get("type") in
                ("durable_object", "durable-object"), "Live Durable Object storage differs")
    metadata = {
        "main_module": "index.js",
        "bindings": [{"name": name, "type": "inherit", "version_id": "latest"} for name in sorted(actual)],
        "compatibility_date": runtime["compatibility_date"],
        "compatibility_flags": runtime.get("compatibility_flags", []),
        "exports": {name: {"type": definition["type"], "storage": definition["storage"]}
                    for name, definition in exports.items()},
        "annotations": {"workers/message": "Connect Chat " + request["source_sha"]},
    }
    return metadata


def main():
    request = json.loads(BASE.read_text())
    require(set(request) == {"mode", "source_sha", "expected_live_version"}, "Unexpected release request fields")
    require(request["mode"] in ("preflight", "deploy"), "Invalid release mode")
    require(SHA.fullmatch(request["source_sha"]), "Invalid source SHA")
    require((ROOT / "source.sha").read_text().strip() == request["source_sha"], "Build commit mismatch")
    require((ROOT / "migrations.sha").read_text().strip() == "0036a98953fc59d0fe1b18c66ace77790fa8751f",
            "Database migrations changed; separate approval and migration required")
    module = ROOT / "index.js"
    require(module.is_file() and 0 < module.stat().st_size < 3_000_000, "Unexpected Worker bundle")
    config = json.loads((ROOT / "worker.config.json").read_text())
    require(re.fullmatch(r"[0-9a-fA-F]{32}", os.environ.get("CLOUDFLARE_ACCOUNT_ID", "")), "Missing account ID")
    require(os.environ.get("CLOUDFLARE_API_TOKEN"), "Missing Cloudflare secret")
    url = "https://api.cloudflare.com/client/v4/accounts/" + os.environ["CLOUDFLARE_ACCOUNT_ID"] + "/workers/scripts/connectchat-api"
    # Keep credential out of the command-line argument list and output. No response bodies/logs.
    with tempfile.TemporaryDirectory() as tmp:
        headers = pathlib.Path(tmp) / "headers"
        headers.write_text("Authorization: Bearer " + os.environ["CLOUDFLARE_API_TOKEN"] + "\n")
        headers.chmod(0o600)
        def api(path, *, data=None, form=None):
            args = ["curl", "--silent", "--show-error", "--max-time", "60",
                    "--header", "@" + str(headers), "--fail", url + path]
            if data is not None:
                args += ["--header", "Content-Type: application/json", "--data-binary", json.dumps(data)]
            if form is not None:
                args += form
            result = subprocess.run(args, capture_output=True, check=False)
            require(result.returncode == 0, "Cloudflare API request failed; HTTP response withheld")
            value = json.loads(result.stdout)
            require(value.get("success") is True, "Cloudflare API rejected request")
            return value["result"]
        def current():
            versions = api("/deployments")["deployments"][0]["versions"]
            require(len(versions) == 1 and versions[0]["percentage"] == 100,
                    "Live deployment is split; stop for review")
            v = versions[0]["version_id"]
            require(UUID.fullmatch(v), "Invalid live version")
            return v
        version = current()
        require(api("/versions")["items"][0]["id"] == version,
                "Latest uploaded version differs from active version; stop for review")
        live = api("/versions/" + version)
        metadata = get_metadata(request, live, config)
        # Verify worker settings exist, but do not print them. Routing, schedules, secrets and data are untouched.
        settings = api("/settings")
        require(not settings.get("placement") or settings["placement"].get("mode") in (None, "off"),
                "Custom placement needs separate review")
        require(not settings.get("cache_options", {}).get("enabled"), "Custom cache settings need separate review")
        print("Build SHA:", request["source_sha"])
        print("Bundle SHA-256:", hashlib.sha256(module.read_bytes()).hexdigest())
        print("Live version:", version)
        print("Production binding and runtime compatibility checks passed.")
        if request["mode"] == "preflight":
            print("Read-only preflight complete; no live changes.")
            return
        # An explicit, reviewed CI-branch commit is required to request a release.
        require(request["expected_live_version"] == version,
                "Expected live version is stale or absent; do not deploy")
        require(current() == version and api("/versions")["items"][0]["id"] == version,
                "Production changed during preflight")
        meta = pathlib.Path(tmp) / "metadata.json"
        meta.write_text(json.dumps(metadata))
        result = api("/versions?bindings_inherit=strict",
                     form=["-F", "metadata=<" + str(meta),
                           "-F", "index.js=@" + str(module) + ";type=application/javascript+module"])
        new = result["id"]
        require(UUID.fullmatch(new), "Upload did not return a version")
        # Read back before deploying. No automatic rollback or destructive changes.
        uploaded = api("/versions/" + new)
        new_bindings = {b["name"]: b["type"] for b in uploaded["resources"]["bindings"]}
        require(new_bindings == EXPECTED_BINDINGS, "New version bindings mismatch; not deployed")
        def public_bindings(v):
            return {b["name"]: b for b in v["resources"]["bindings"] if b["type"] != "secret_text"}
        require(public_bindings(uploaded) == public_bindings(live),
                "Non-secret binding targets differ; not deployed")
        require(uploaded["resources"]["script_runtime"].get("compatibility_date") ==
                live["resources"]["script_runtime"].get("compatibility_date"),
                "Uploaded runtime date differs; not deployed")
        require(current() == version and api("/versions")["items"][0]["id"] == new,
                "Production changed during upload; new version not deployed")
        api("/deployments", data={"strategy": "percentage", "versions": [{"version_id": new, "percentage": 100}]})
        require(current() == new, "Deployment not yet confirmed")
        print("Deployed code-only Worker version:", new)

if __name__ == "__main__":
    try:
        main()
    except (Exception, KeyboardInterrupt) as e:
        # Only explicitly authored validation errors can be logged; never API JSON, secrets or configuration.
        print("Release stopped: " + (str(e) if type(e) is RuntimeError else type(e).__name__), file=sys.stderr)
        sys.exit(1)
