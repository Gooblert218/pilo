"""Compile the optional public GIS directory. Never execute upstream transforms."""
import argparse
import json
from pathlib import Path
import re
import tarfile
from urllib.parse import urlsplit

import pyogrio
import shapely
from import_addresses import LAYERS

# Only HTTPS point layer endpoints. Filter unsupported field expressions, skipped
# sources, untrusted URL shapes and datasets known to contain parcel polygons.
HOST = re.compile(r"services\d*\.arcgis\.com|(?:[a-z0-9-]+\.)+(?:gov|us)|geo\.forsythco\.com|gis\.districtiii\.org")
FIELD = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,63}")
FILTERS = {"ga/forsyth": "STATUS='Current'", "ga/fulton": "Status='Active'"}


def fields(value):
    if isinstance(value, str):
        value = [value]
    if isinstance(value, list) and all(isinstance(v, str) and FIELD.fullmatch(v) for v in value):
        return value
    return []


def source(key, layer, area):
    if layer.get("protocol") != "ESRI" or layer.get("skip") or layer.get("request"):
        return
    url = layer.get("data")
    if not isinstance(url, str):
        return
    url = url.rstrip("/")
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not HOST.fullmatch(parsed.netloc.lower())
            or parsed.query or parsed.fragment or not re.search(r"/(?:Map|Feature)Server/\d+$", url, re.I)
            or re.search("parcel|assessor|cadastr|ownership|taxlot", url, re.I)):
        return
    rule = layer.get("conform", {})
    number, street = fields(rule.get("number")), fields(rule.get("street"))
    if not number or not street:
        return
    license_info = layer.get("license") or {}
    if not isinstance(license_info, dict) or license_info.get("share-alike"):
        return
    if re.search("prohibit|non.commercial|no redistribution|no commercial|may not be used",
                 json.dumps(license_info), re.I):
        return
    credit = license_info.get("attribution name") or area["name"]
    if key == "ga/forsyth":
        credit = "GIS Department, Forsyth County, Georgia · Sale prohibited without written permission"
        number = ["PREADDRNUM", "ADDRNUM", "ADDRNUMSUF"]
    return dict(state=area["state"], bounds=area["bounds"], url=url, number=number, street=street,
                city=fields(rule.get("city")), zip=fields(rule.get("postcode")),
                filter=FILTERS.get(key, "1=1"), credit=f"{credit} · {key} · {url}")


def areas(path):
    meta, _, shapes, cols = pyogrio.raw.read(path, columns=["GEOID", "NAMELSAD", "STUSPS", "STATE_NAME"])
    result = {}
    for shape, values in zip(shapes, zip(*cols)):
        row = dict(zip(meta["fields"], values))
        state, geoid = str(row["STUSPS"]), str(row["GEOID"])
        bounds = [round(v, 4) for v in shapely.from_wkb(shape).bounds]
        result[geoid] = dict(name=f"{row['NAMELSAD']}, {state}", state=state, bounds=bounds)
        region = result.setdefault(geoid[:2], dict(name=str(row["STATE_NAME"]), state=state, bounds=bounds))
        a, b, c, d = region["bounds"]
        x, y, z, w = bounds
        region["bounds"] = [min(a, x), min(b, y), max(c, z), max(d, w)]
    return result


def supplements(lookup):
    # These layers require an explicit mapping. The parcel services expose
    # either a point or a centroid, never a verified rooftop coordinate.
    for name, geoid, number, street, city, postcode in (
        ("honolulu", "15003", ["full_number"], ["streetname"], ["city"], ["zip"]),
        ("nh", "33", [], ["StreetAddress"], ["Town"], []),
        ("ingham", "26065", [], ["PROP_ADDR"], ["CITY"], ["ZIP"]),
        ("oklahoma", "40109", [], ["location"], ["locationcity"], []),
        ("dauphin", "42043", ["house_numb"], ["prefix_dir", "street_nam", "street_suf", "post_direc"], ["city"], ["zip_code"]),
    ):
        area = lookup[geoid]
        url, _, credit = LAYERS[name]
        yield dict(state=area["state"], bounds=area["bounds"], url=url, number=number,
                   street=street, city=city, zip=postcode, filter="1=1", credit=f"{credit} · {url}",
                   parcel=name != "honolulu", centroid=name not in {"honolulu", "nh"})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", help="OpenAddresses repository tar.gz")
    parser.add_argument("counties", help="US Census national county boundary zip")
    args = parser.parse_args()
    lookup = areas(args.counties)
    entries = {}
    with tarfile.open(args.sources) as archive:
        for member in archive:
            match = re.search(r"/sources/us/([a-z]{2}/[\w-]+)\.json$", member.name)
            if not match or not member.isfile():
                continue
            doc = json.load(archive.extractfile(member))
            area = lookup.get(doc.get("coverage", {}).get("US Census", {}).get("geoid"))
            if not area or area["state"].lower() != match[1][:2]:
                continue
            for layer in doc.get("layers", {}).get("addresses", []):
                item = source(match[1], layer, area)
                if item:
                    entries.setdefault(item["url"], item)
    for item in supplements(lookup):
        entries[item["url"]] = item
    rows = sorted(entries.values(), key=lambda r: (r["state"], r["url"]))
    print(len(rows), "candidate layers across", len({r["state"] for r in rows}), "states and districts")
    path = Path("src/addresses/sources.json")
    path.write_text("[\n" + ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":"))
                                         for row in rows) + "\n]\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
