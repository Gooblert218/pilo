"""Test two sessions on a temporary, loopback-only server and SQLite DB."""
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, build_opener, HTTPCookieProcessor

exe = Path("target/release", "pilo.exe" if os.name == "nt" else "pilo").resolve()

def client(url):
    opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def call(action, expected=200, **fields):
        data = json.dumps(dict(action=action, **fields)).encode()
        request = Request(url, data, {"Content-Type": "application/json"})
        try:
            with opener.open(request, timeout=5) as response:
                assert response.status == expected
                return json.load(response)
        except HTTPError as error:
            assert error.code == expected, (action, error.code, error.read())
    return call

def verify(url):
    alice, bob = client(url), client(url)
    report = dict(region="atlanta", kind="Traffic", point=[-84.39,33.77])
    alice("session", 401)
    alice("delete", 401)
    alice("verifiedgoogle", 422, user="alice")
    assert len(alice("challenge")["nonce"]) == 64
    alice("google", 413, token="x"*17000)
    alice("google", 503, token="fake")
    alice("add", 401, **report)
    issue = dict(kind="Missing building", point=report["point"], note="Test footprint")
    alice("correction", 401, **issue)
    alice("register", user="alice", password="temporary test 1")
    alice("correction", **issue)
    alice("correction", 400, **(issue | {"point": [0,0]}))
    alice("correction", 400, **(issue | {"note": "x" * 401}))
    assert not bob("feed",region="usa")["reports"]
    alice("add", **report)
    row = bob("feed", region="atlanta")["reports"][0]
    assert row["name"] == "Traffic" and row["point"] == report["point"]
    assert bob("feed",region="savannah")["reports"] == []
    bob("confirm",401,id=row["id"])
    bob("register", user="bob", password="temporary test 2")
    for region, point in [("usa", [-149.9, 61.22]), ("honolulu", [-157.85, 21.3]),
                          ("washington", [-77.04, 38.89])]:
        bob("add", region=region, point=point, kind="Crash")
        shared, = alice("feed", region=region)["reports"]
        assert shared["point"] == point and shared["name"] == "Crash"
    bob("add", 400, region="usa", point=[0, 0], kind="Traffic")
    bob("add", 400, region="washington", point=[-84.39, 33.77], kind="Traffic")
    bob("confirm",id=row["id"])
    bob("clear",id=row["id"])
    assert not alice("feed",region="atlanta")["reports"]
    bob("logout")
    bob("add",401,**report)
    bob("login",401,user="bob",password="incorrect password")
    bob("login",user="bob",password="temporary test 2")
    bob("add",**report)
    with sqlite3.connect(root/".pilo/community.sqlite") as db:
        assert db.execute("SELECT kind, note FROM corrections").fetchall() == [(issue["kind"], issue["note"])]
        db.execute("UPDATE reports SET expires=0")
    db.close()
    assert alice("session")["user"] == "alice"
    other = client(url)
    other("login", user="alice", password="temporary test 1")
    alice("delete")
    other("session", 401)
    alice("login", 401, user="alice", password="temporary test 1")
    with sqlite3.connect(root/".pilo/community.sqlite") as db:
        assert not db.execute("SELECT * FROM corrections").fetchall()
    db.close()
    assert not alice("feed",region="atlanta")["reports"]

with TemporaryDirectory() as directory:
    root = Path(directory)
    (root/"data").mkdir()
    catalog=Path("data/regions.json").read_bytes()
    (root/"data/regions.json").write_bytes(catalog)
    for key in json.loads(catalog):
        (root/"data"/(key+".json")).write_text("{}")
    server = subprocess.Popen([str(exe)],cwd=root,stdout=subprocess.PIPE,
                              env=dict(os.environ, PILO_PORT="0", PILO_BIND="127.0.0.1",
                                       PILO_SECURE_COOKIES="0", PILO_GOOGLE_CLIENT_ID=""), text=True)
    try:
        verify(server.stdout.readline().split()[-1]+"/community")
    finally:
        server.terminate()
        server.wait(timeout=5)
print("Accounts, report sync and expiration passed.")
