#!/usr/bin/env python3
"""Owner command. Set the Cloudflare Worker secret from a hidden prompt, then verify staging on HTTPS."""
import base64
import getpass
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

ORIGIN = "https://staging.truckeevibes.com"
TARGET = json.loads((Path.home() / "Library/Application Support/TruckeeVibesStaging/target.json").read_text())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def probe(path, value=None):
    headers = {"Cache-Control": "no-cache"}
    if value is not None:
        token = base64.b64encode((TARGET["user"] + ":" + value).encode()).decode("ascii")
        headers["Authorization"] = "Basic " + token
    try:
        response = urllib.request.build_opener(NoRedirect).open(urllib.request.Request(ORIGIN + path, headers=headers), timeout=15)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        return response.status, response.headers.get("X-Robots-Tag", ""), response.read(96_000)


def main():
    password = getpass.getpass("Choose the new password for staging.truckeevibes.com (hidden): ")
    if not password or not password.strip() or password != password.strip() or any(c in password for c in "\r\n"):
        raise SystemExit("Use a nonempty single-line password with no leading or trailing whitespace.")
    if password != getpass.getpass("Confirm the staging password (hidden): "):
        raise SystemExit("Passwords differ. Run the command again.")
    print("Saving the staging Worker password…", flush=True)
    env = dict(os.environ, CLOUDFLARE_ACCOUNT_ID=TARGET["account_id"])
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["npx", "--yes", "wrangler@4.162.0", "secret", "put", "STAGING_PASSWORD", "--name", "truckeevibes-staging"],
                       cwd=tmp, env=env, input=password.encode(), check=True)
    for _ in range(20):
        try:
            code, robots, _ = probe("/", password)
            if code == 200 and "noindex" in robots: break
        except OSError:
            pass
        time.sleep(3)
    else:
        raise SystemExit("Password saved. Authenticated HTTPS verification did not finish. Report that message to the agent.")
    if probe("/")[0] != 401 or probe("/", secrets.token_urlsafe(32))[0] != 401:
        raise SystemExit("Unexpected access check result. Report that message to the agent.")
    details = [probe(path, password) for path in ("/sources/", "/build-info.json")]
    print("Verified protected HTTPS access. Open " + ORIGIN + "/ with username " + TARGET["user"] + " and the password you just entered.")
    if all(c == 200 and "noindex" in robots for c, robots, _ in details):
        print("Verified the calendar and Sources build are served on staging.", flush=True)
        verifier = Path(__file__).with_name("verify-staging-login.mjs")
        subprocess.run(["node", str(verifier)], input=json.dumps({"user":TARGET["user"], "password":password}).encode(), check=True)
    else:
        print("The protected staging host is ready. The application build is still being prepared.")


if __name__ == "__main__":
    main()
