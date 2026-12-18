"""Stream US DOT NAD, county ArcGIS or normalized CSV points to Pilo's local index."""
import argparse
import csv
import json
import os
import re
from pathlib import Path
import subprocess
from time import sleep
from urllib.parse import urlencode
from urllib.request import urlopen
from urllib.error import URLError

LAYERS = {
    "forsyth": (
        "https://geo.forsythco.com/gis/rest/services/Public/Site_Addresses/FeatureServer/2",
        "PREADDRNUM,ADDRNUM,ADDRNUMSUF,FULLNAME,MUNICIPALITY,ZIPCODE",
        "GIS Department, Forsyth County, Georgia · Current site addresses",
    ),
    "nad": (
        "https://services.arcgis.com/xOi1kZaI0eWDREZv/ArcGIS/rest/services/Address_Points_from_National_Address_Database_view/FeatureServer/0",
        "AddNo_Full,Add_Number,StNam_Full,Post_City,Inc_Muni,State,Zip_Code",
        "US DOT · National Address Database (public domain)",
    ),
    "honolulu": (
        "https://services.arcgis.com/tNJpAOha4mODLkXz/arcgis/rest/services/Cadastral_2020/FeatureServer/3",
        "full_number,streetname,city,zip",
        "City and County of Honolulu · Honolulu Land Information System",
    ),
    "fulton": (
        "https://services1.arcgis.com/AQDHTHDrZzfsFsB5/ArcGIS/rest/services/Address_Points/FeatureServer/0",
        "StNumber,PreDir,PreType,Name,PostType,PostDir,City,State,Zip",
        "Fulton County Department of Information Technology · GIS Division",
    ),
    "hughes": (
        "https://gis.districtiii.org/server/rest/services/HUGHES_COUNTY_WEB_LAYERS/MapServer/29",
        "STR_NUM,PRE_DIR,STR_NAME,STR_TYPE,POST_DIR,CITY,STATE,ZIP_CODE",
        "Hughes County, SD / Planning and Development District III",
    ),
    "nh": (
        "https://nhgeodata.unh.edu/nhgeodata/rest/services/CAD/ParcelMosaic/MapServer/0",
        "StreetAddress,Town",
        "NH GRANIT · New Hampshire Parcel Mosaic",
    ),
    "ingham": (
        "https://services1.arcgis.com/pNPbgWy7hpfFGWoZ/ArcGIS/rest/services/Tax_Parcel/FeatureServer/0",
        "PROP_ADDR,CITY,ZIP",
        "Ingham County, MI · Tax Parcels",
    ),
    "dauphin": (
        "https://services2.arcgis.com/EEtiX55QzkHKYQKY/arcgis/rest/services/DC_Parcels/FeatureServer/0",
        "house_numb,prefix_dir,street_nam,street_suf,post_direc,city,zip_code",
        "Dauphin County Information Technology and Tax Assessment · For reference use only",
    ),
    "oklahoma": (
        "https://services8.arcgis.com/euhkr1dAJeQBIjV0/arcgis/rest/services/TaxParcelsPublics_view/FeatureServer/0",
        "location,locationcity",
        "Oklahoma County Assessor · Public parcels",
    ),
}
STATES = {"forsyth": "GA", "honolulu": "HI", "hughes": "SD", "nh": "NH", "ingham": "MI",
          "dauphin": "PA", "oklahoma": "OK", "fulton": "GA"}
PARCELS = {"nh", "ingham", "dauphin", "oklahoma"}


def arcgis(layer, bounds, offset=0):
    url, fields, _ = LAYERS[layer]
    params = dict(f="json", outSR=4326, inSR=4326, geometry=",".join(map(str, bounds)),
                  geometryType="esriGeometryEnvelope", spatialRel="esriSpatialRelIntersects",
                  where={"fulton": "Status='Active'", "forsyth": "STATUS='Current'"}.get(layer, "1=1"),
                  orderByFields="FID" if layer in {"ingham", "dauphin"} else "OBJECTID",
                  outFields=fields, resultRecordCount=1000, resultOffset=offset)
    if layer in PARCELS - {"nh"}:
        params.update(returnCentroid="true", returnGeometry="false")
    while True:
        for attempt in range(4):
            try:
                with urlopen(url + "/query?" + urlencode(params), timeout=25) as response:
                    data = json.load(response)
                break
            except (URLError, TimeoutError, ConnectionError):
                if attempt == 3:
                    raise
                sleep(2 ** attempt)
        if "error" in data:
            raise ValueError(data["error"])
        for feature in data["features"]:
            point = feature.get("geometry") or feature.get("centroid")
            if point:
                yield feature["attributes"] | {"lon": point["x"], "lat": point["y"]}
        if not data.get("exceededTransferLimit"):
            break
        if not data["features"]:
            raise ValueError("GIS server returned an empty page before the end of the layer")
        params["resultOffset"] += len(data["features"])
        sleep(0.5)


def gis_points(path, name, bounds):
    """Read a bounded subset of a local NAD/NG911 point layer, in its own CRS."""
    import pyogrio
    import pyproj
    import shapely

    crs = pyogrio.read_info(path, layer=name)["crs"]
    project = pyproj.Transformer.from_crs(4326, crs, always_xy=True)
    unproject = pyproj.Transformer.from_crs(crs, 4326, always_xy=True)
    meta, _, shapes, columns = pyogrio.raw.read(
        path, layer=name, bbox=project.transform_bounds(*bounds))
    for encoded, values in zip(shapes, zip(*columns)):
        if not encoded:
            continue
        point = shapely.from_wkb(encoded)
        if point.geom_type != "Point" or point.is_empty:
            continue
        lon, lat = unproject.transform(point.x, point.y)
        yield dict(zip(meta["fields"], values)) | {"lon": lon, "lat": lat}


def address(row, source, layer):
    fields = {k.strip().lower(): str(v or "").strip() for k, v in row.items() if k}

    def first(*keys):
        return next((fields[k] for k in keys
                     if fields.get(k) and fields[k].lower() != "not stated"), "")

    number = first("number", "addno_full", "add_number", "full_number", "stnumber", "str_num", "house_numb")
    if layer == "forsyth":
        number = first("preaddrnum") + first("addrnum") + first("addrnumsuf")
    street = first("street", "stnam_full", "streetname", "fullname")
    city = first("city", "post_city", "post_comm", "inc_muni", "town", "locationcity", "municipality")
    if not street and first("st_name"):
        street = " ".join(filter(None, map(first, (
            "st_premod", "st_predir", "st_pretyp", "st_presep", "st_name",
            "st_postyp", "st_posdir", "st_posmod"))))
        if not first("addno_full"):
            number = first("addnum_pre") + number + first("addnum_suf")
    if layer in {"nh", "ingham", "oklahoma"}:
        full = first("streetaddress", "prop_addr", "location")
        match = re.match(r"^(\d+[\w-]*)\s+(.+)$", full)
        if not match:
            raise ValueError("Missing street number")
        number, street = match.groups()
        if city and street.lower().endswith(" " + city.lower()):
            street = street[:-len(city)].strip()
        street = re.split(r"\s+(?:APT |UNIT |#)", street, flags=re.I)[0]
    if not street:
        parts = [first("predir", "pre_dir", "prefix_dir"), first("pretype"),
                 first("name", "str_name", "street_nam"), first("posttype", "str_type", "street_suf"),
                 first("postdir", "post_dir", "post_direc")]
        street = " ".join(p for p in parts if p and p != "0")
    return dict(number=number, street=street, city=city, parcel=layer in PARCELS,
                state=STATES.get(layer, first("state")),
                zip=first("zip", "zip_code", "post_code", "zipcode"), source=source,
                point=[float(first("lon", "longitude")), float(first("lat", "latitude"))])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", help=", ".join(LAYERS) + " or a CSV file")
    parser.add_argument("--bounds", nargs=4, type=float, metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--credit", help="Dataset name, publisher, version and license for a local file")
    parser.add_argument("--layer", help="Read a named local GIS point layer instead of CSV")
    parser.add_argument("--offset", type=int, default=0, help="Resume a paginated live layer at this record")
    parser.add_argument("--exe", type=Path, default=Path("target/release", "pilo.exe" if os.name == "nt" else "pilo"))
    args = parser.parse_args()
    if args.input in LAYERS:
        if not args.bounds:
            parser.error("--bounds is required for a live layer")
        source = LAYERS[args.input][2]
        rows = arcgis(args.input, args.bounds, args.offset)
    elif args.layer:
        if not args.credit or not args.bounds:
            parser.error("--credit and --bounds are required for a local point layer")
        source = args.credit
        rows = gis_points(args.input, args.layer, args.bounds)
    else:
        if not args.credit:
            parser.error("--credit is required for a file")
        source = args.credit
        rows = csv_rows(args.input)
    with subprocess.Popen([args.exe.resolve(), "import-addresses"], stdin=subprocess.PIPE) as proc:
        for row in rows:
            try:
                item = address(row, source, args.input)
            except ValueError:
                continue
            proc.stdin.write((json.dumps(item, allow_nan=False) + "\n").encode())
        proc.stdin.close()
        if proc.wait():
            raise SystemExit(proc.returncode)


def csv_rows(path):
    with open(path, encoding="utf-8-sig", newline="") as handle:
        dialect = csv.Sniffer().sniff(handle.readline(), delimiters=",|\t")
        handle.seek(0)
        yield from csv.DictReader(handle, dialect=dialect)


if __name__ == "__main__":
    main()
