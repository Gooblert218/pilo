"""Probe one area per state using a running local Pilo server.

This live diagnostic populates the server cache and may contact public tile
and GIS providers. Counts refer to whole tiles and say nothing about the
completeness of a state, household or street. No addresses are printed.
"""
import argparse
import json
import math
import sqlite3
from urllib.request import urlopen
from urllib.error import URLError

SAMPLES = """AL 32.38 -86.31
AK 61.20 -149.88
AZ 33.45 -112.07
AR 34.74 -92.27
CA 38.57 -121.48
CO 39.73 -104.98
CT 41.76 -72.69
DE 39.16 -75.52
FL 30.44 -84.28
GA 34.30528 -84.06755
HI 21.31 -157.85
ID 43.62 -116.20
IL 39.80 -89.65
IN 39.76 -86.15
IA 41.59 -93.62
KS 39.05 -95.68
KY 38.19 -84.87
LA 30.45 -91.18
ME 44.31 -69.78
MD 38.98 -76.49
MA 42.35 -71.06
MI 42.73 -84.55
MN 44.95 -93.09
MS 32.30 -90.18
MO 38.57 -92.17
MT 46.59 -112.03
NE 40.81 -96.70
NV 39.16 -119.76
NH 43.20 -71.54
NJ 40.22 -74.76
NM 35.68 -105.94
NY 42.65 -73.76
NC 35.78 -78.64
ND 46.81 -100.78
OH 39.96 -83.00
OK 35.47 -97.52
OR 44.94 -123.03
PA 40.26 -76.88
RI 41.82 -71.41
SC 34.00 -81.03
SD 44.37 -100.35
TN 36.16 -86.78
TX 30.27 -97.74
UT 40.76 -111.89
VT 44.26 -72.58
VA 37.54 -77.43
WA 47.04 -122.90
WV 38.35 -81.63
WI 43.07 -89.39
WY 41.14 -104.82"""


def sample(state, lat, lon):
    x = int((lon + 180) / 360 * 16384)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) * 8192)
    base = "http://127.0.0.1:4317"
    with urlopen(f"{base}/addresses/{x}/{y}", timeout=30) as response:
        details = [row[1] for row in json.load(response) if state in row[1].split()]
    with urlopen(f"{base}/tiles/buildings/{x}/{y}", timeout=30) as response:
        size = len(response.read())
    estimates = sum(detail.startswith("Estimated") for detail in details)
    return len(details) - estimates, estimates, size


def cached_gaps():
    """Include all cached zoom 14 tiles, without printing street addresses."""
    with sqlite3.connect("file:.pilo/addresses.sqlite?mode=ro", uri=True) as db:
        for tile, count in db.execute("""
            SELECT t.tile, count(a.id) FROM tiles t LEFT JOIN addresses a ON a.tile=t.tile
            GROUP BY t.tile HAVING count(CASE WHEN a.detail NOT LIKE 'Estimated%' THEN 1 END)=0
            ORDER BY t.tile
        """):
            x, y = divmod(tile, 16384)
            lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 0.5) / 16384))))
            lon = (x + 0.5) / 16384 * 360 - 180
            print(f"{x}/{y}  {lat:.4f}, {lon:.4f}  " + ("estimates only" if count else "empty"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local", action="store_true", help="List cached tiles without site points, offline")
    if parser.parse_args().local:
        cached_gaps()
        return
    print("State  Address points  Parcel estimates  Extra outline bytes")
    gaps = []
    for line in SAMPLES.splitlines():
        state, lat, lon = line.split()
        try:
            points, estimates, size = sample(state, float(lat), float(lon))
            print(f"{state}     {points:14}  {estimates:16}  {size:19}", flush=True)
            if not points:
                gaps.append(state + (" (estimates only)" if estimates else " (empty)"))
        except (URLError, TimeoutError) as exc:
            print(state, "unavailable", exc, flush=True)
            gaps.append(state + " (unavailable)")
    print("Areas to review", ", ".join(gaps) or "none in this sample")


if __name__ == "__main__":
    main()
