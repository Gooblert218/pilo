"""Generate the app's public configuration. Never put OAuth secrets here."""
import os
import plistlib
import re
from pathlib import Path
from urllib.parse import urlsplit


def build_environment(path=Path(".env")):
    env = dict(os.environ)
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            key, _, value = line.partition("=")
            if key.strip() in ("PILO_SERVER_URL", "PILO_GOOGLE_IOS_CLIENT_ID", "PILO_GOOGLE_CLIENT_ID"):
                env.setdefault(key.strip(), value.strip().strip("\"'"))
    return env


def configuration(env):
    server = env.get("PILO_SERVER_URL", "").rstrip("/")
    ios = env.get("PILO_GOOGLE_IOS_CLIENT_ID", "")
    audience = env.get("PILO_GOOGLE_CLIENT_ID", "")
    if server:
        url = urlsplit(server)
        local = url.hostname in ("localhost", "127.0.0.1") and url.scheme == "http"
        if (not url.hostname or url.username is not None or url.query or url.fragment
                or url.path or (url.scheme != "https" and not local)):
            raise ValueError("PILO_SERVER_URL must be an HTTPS origin or loopback URL")
    info = {"PiloServer": server}
    if ios or audience:
        if not server or not all(re.fullmatch(r"[a-zA-Z0-9-]+\.apps\.googleusercontent\.com", s)
                                 for s in (ios, audience)) or ios == audience:
            raise ValueError("Google requires a server URL and distinct iOS and Web client IDs")
        info.update(GIDClientID=ios, GIDServerClientID=audience,
                    CFBundleURLTypes=[{"CFBundleURLSchemes": [".".join(reversed(ios.split(".")))]}])
    return info


if __name__ == "__main__":
    path = Path("ios/Generated/Config.plist")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps(configuration(build_environment())))
