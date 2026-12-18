"""Exercise the national API using loopback-only Photon and OSRM fixtures."""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

exe = Path("target/release", "pilo.exe" if os.name == "nt" else "pilo").resolve()
points = [[-74, 40.75], [-73.97, 40.75], [-73.99, 40.75], [-73.96, 40.75]]
order = [0, 2, 1, 3]


class Provider(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        if url.path == "/api/" and query["q"] == ["RaceTrac"]:
            assert query["lat"] == ["40.75"] and query["lon"] == ["-74.00"]
            data = {"features": [
                {"geometry": {"coordinates": points[i]},
                 "properties": {"countrycode": "US", "name": name}}
                for i, name in [(0, "RaceTrac Drive"), (3, "RaceTrac"), (2, "RaceTrac")]]}
        elif url.path == "/api/":
            assert query["q"] == ["New York"] and query["countrycode"] == ["US"]
            data = {"features": [
                {"geometry": {"coordinates": points[0]},
                 "properties": {"countrycode": code, "name": "Station", "city": "New York"}}
                for code in ("US", "CA")]}
        elif url.path.startswith("/table/"):
            data = {"durations": [[0, 9, 1, 9], [9, 0, 9, 1], [9, 1, 0, 9], [9, 9, 9, 0]]}
        else:
            assert url.path.startswith("/route/v1/driving/")
            path = [list(map(float, pair.split(","))) for pair in url.path.split("/")[-1].split(";")]
            assert path == [points[i] for i in order]
            assert query["steps"] == ["true"]
            legs = [{"steps": [{"geometry": {"coordinates": [a, b]}, "name": "Main",
                                "maneuver": {"type": "depart"},
                                "intersections": [{"lanes": [
                                    {"valid": False, "indications": ["straight"]},
                                    {"valid": True, "indications": ["right"]}]}]},
                               {"geometry": {"coordinates": [b, b]}, "maneuver": {"type": "arrive"}}]}
                    for a, b in zip(path, path[1:])]
            data = {"routes": [{"distance": 3220, "duration": 300, "legs": legs}]}
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(data).encode())


def verify(url):
    def post(expected=200, **body):
        request = Request(url, json.dumps(body).encode(), {"Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=10) as response:
                assert response.status == expected
                return json.load(response)
        except HTTPError as error:
            assert error.code == expected, error.read()

    post(400, action="route", mode="car", stops=[points[0], [0, 0]])
    post(400, action="route", mode="plane", stops=points)
    post(400, action="route", mode="car", stops=[points[0]] * 2)
    assert post(action="search", query="New York") == [["Station", "New York", points[0]]]
    hits = post(action="search", query="racetrack", near=[-74.001, 40.751])
    assert [p[2] for p in hits] == [points[2], points[3], points[0]]
    post(400, action="search", query="Burger King", near=[0,0])
    route, = post(action="route", mode="car", stops=points)
    assert route["order"] == order and route["line"] == [points[i] for i in order]
    assert route["arrivals"] == [0, 1, 2, 3]
    assert [step["index"] for step in route["steps"]] == [0, 1, 2]
    assert [lane["valid"] for lane in route["steps"][0]["lanes"]] == [False, True]


with HTTPServer(("127.0.0.1", 0), Provider) as provider, TemporaryDirectory() as temp:
    Thread(target=provider.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{provider.server_port}"
    root = Path(temp, "data")
    root.mkdir()
    (root / "regions.json").write_text("{}")
    env = dict(os.environ, PILO_BIND="127.0.0.1", PILO_PORT="0",
               PILO_PHOTON=base, PILO_OSRM_CAR=base, NO_PROXY="127.0.0.1")
    server = subprocess.Popen([str(exe)], cwd=temp, stdout=subprocess.PIPE, text=True, env=env)
    try:
        verify(server.stdout.readline().split()[-1] + "/national")
    finally:
        server.terminate()
        server.wait(timeout=5)
        provider.shutdown()
print("US search, routing, stop order, maneuver indices and validation passed.")
