"""Run against an isolated address DB. No public services or API keys needed."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

exe = Path("target/release", "pilo.exe" if os.name == "nt" else "pilo").resolve()
importer = Path("tools/import_addresses.py").resolve()
requests = []


class Provider(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        requests.append(url.path)
        if url.path == "/api/":
            result = {"features": []}
        else:
            assert url.path == "/census"
            street = parse_qs(url.query)["address"][0].split(",")[0]
            result = {"result": {"addressMatches": [
                {"matchedAddress": street + ", ATLANTA, GA, 30310",
                 "coordinates": {"x": -84.42085, "y": 33.71815}}]}}
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())


def verify(base):
    def post(path, text):
        body = json.dumps(dict(query=text, action="search")).encode()
        req = Request(base + path, body, {"Content-Type": "application/json"})
        return json.load(urlopen(req, timeout=8))

    rows = json.load(urlopen(base + "/addresses/4349/6560"))
    assert len(rows) == 2, rows
    assert "fixture" in urlopen(base + "/addresses/credits").read().decode()
    assert post("/addresses/search", "1000 Dill Ave SW 30310")[0][0] == "1000 Dill Avenue Southwest"
    assert post("/addresses/search", "12 Pine Street, Seattle, Washington 98101-1234")[0][0] == "12 Pine Street"
    assert post("/addresses/search", "5345 Example Cove, Cumming, Georgia 30041")[0][0] == "5345 Example Cv"
    assert post("/addresses/search", "100 Dill Ave") == []
    assert post("/addresses/search", "12 Pine St 98101")[0][1] == "Seattle, WA 98101"
    assert post("/addresses/search", "91-023 Test Rd")[0][1] == "Honolulu, HI 96814"
    assert not requests, "Typing must not contact geocoders"
    exact, = post("/national", "1000 Dill Ave, Atlanta GA")
    assert exact[2] == [-84.420877, 33.718124], exact
    estimate, = post("/national", "1001 Dill Ave, Atlanta GA")
    assert estimate[1].startswith("Estimated") and estimate[2] == [-84.42085, 33.71815]
    assert requests.count("/census") == 2


with HTTPServer(("127.0.0.1", 0), Provider) as provider, TemporaryDirectory() as temp:
    Thread(target=provider.serve_forever, daemon=True).start()
    upstream = f"http://127.0.0.1:{provider.server_port}"
    root = Path(temp)
    (root / "data").mkdir()
    (root / "data/regions.json").write_text("{}")
    (root / "points.csv").write_text(
        "number,street,city,state,zip,lon,lat\n"
        "1000,Dill Avenue Southwest,Atlanta,GA,30310,-84.420877,33.718124\n"
        "1000,Dill Ave,Atlanta,GA,30310,-84.420882,33.718131\n"
        "1002,Dill Ave,Atlanta,GA,30310,-84.421112,33.718101\n"
        "12,Pine Street,Seattle,WA,98101,-122.34,47.61\n"
        "5345,Example Cv,Cumming,GA,30041,-84.1,34.2\n"
        "91-023,Test Road,Honolulu,HI,96814,-157.85,21.31\n"
        "12,Invalid Road,Seattle,WA,98101,0,0\n")
    for _ in range(2):
        subprocess.run([sys.executable, importer, "points.csv", "--credit", "fixture",
                        "--exe", exe], cwd=temp, check=True)
    env = dict(os.environ, PILO_BIND="127.0.0.1", PILO_PORT="0", PILO_OVERTURE="off",
               PILO_PHOTON=upstream, PILO_CENSUS=upstream + "/census", NO_PROXY="127.0.0.1")
    summary = subprocess.check_output([exe, "cache-addresses", "-84.4212", "33.718",
                                       "-84.4208", "33.7182"], cwd=temp, text=True, env=env)
    assert "2 indexed records, 0 failed" in summary, summary
    server = subprocess.Popen([exe], cwd=temp, stdout=subprocess.PIPE, text=True, env=env)
    try:
        verify(server.stdout.readline().split()[-1])
    finally:
        server.terminate()
        server.wait(timeout=5)
        provider.shutdown()
print("Multi-state import, deduplication, abbreviation, ZIP, exact point and estimated fallback passed.")
