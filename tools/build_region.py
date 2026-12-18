"""Compile a city-sized offline region from an OpenStreetMap extract."""
import argparse
import json
from collections import defaultdict
from pathlib import Path
import re

import osmium

# west, south, east, north
ATLANTA = (-84.46, 33.697, -84.313, 33.843)
CAR, BIKE, WALK = 1, 2, 4
# Display rank, typical uncongested urban speed in mph, default access.
ROADS = {
    "motorway": (5, 55, CAR), "trunk": (4, 40, CAR),
    "primary": (4, 35, 7), "secondary": (3, 30, 7), "tertiary": (3, 25, 7),
    "residential": (2, 20, 7), "unclassified": (2, 20, 7),
    "living_street": (2, 10, 7), "service": (1, 8, 7),
    "cycleway": (0, 0, BIKE), "footway": (0, 0, WALK), "steps": (0, 0, WALK),
    "pedestrian": (0, 0, WALK), "path": (0, 0, WALK | BIKE),
}


def road_info(tags):
    kind = tags.get("highway", "")
    base = kind.removesuffix("_link")
    if base not in ROADS or tags.get("area") == "yes":
        return
    rank, speed, access = ROADS[base]
    if kind.endswith("_link"):
        speed, rank = 20, 3
    if tags.get("access") in ("no", "private", "customers"):
        access = 0
    for key, mask in [("vehicle", CAR | BIKE), ("motor_vehicle", CAR),
                      ("motorcar", CAR), ("bicycle", BIKE), ("foot", WALK)]:
        if tags.get(key) in ("no", "private", "dismount"):
            access &= ~mask
        elif tags.get(key) in ("yes", "designated", "permissive"):
            access |= mask
    if not access:
        return
    limit = re.match(r"^(\d+)( mph)?$", tags.get("maxspeed", ""))
    if limit and speed:
        speed = min(speed, int(limit[1]) * (1 if limit[2] else 0.6214))
    oneway = tags.get("oneway", "yes" if base == "motorway" or
                      tags.get("junction") == "roundabout" else "no")
    restricted = CAR | (0 if tags.get("oneway:bicycle") == "no" else BIKE)
    forward = access & ~restricted if oneway == "-1" else access
    backward = access & ~restricted if oneway in ("yes", "1", "true") else access
    return rank, max(1, round(speed)), forward, backward


def land_type(tags):
    if tags.get("natural") == "water" or tags.get("waterway") == "riverbank":
        return "water"
    if (tags.get("leisure") in ("park", "garden", "golf_course", "pitch", "playground")
            or tags.get("landuse") in ("forest", "grass", "cemetery", "recreation_ground")
            or tags.get("natural") in ("wood", "scrub", "grassland")):
        return "park"
    if tags.get("building"):
        return "building"
    if tags.get("amenity") in ("university", "college", "school", "hospital"):
        return "campus"


def turns(source, road_ids, node_ids):
    """Collect unconditional motorcar restrictions with a single via node."""
    result = []
    relations = osmium.FileProcessor(source, osmium.osm.RELATION)
    for rel in relations.with_filter(osmium.filter.TagFilter(("type", "restriction"))):
        kind = rel.tags.get("restriction:motorcar", rel.tags.get("restriction", ""))
        if kind not in {"no_left_turn", "no_right_turn", "no_straight_on", "no_u_turn",
                        "only_left_turn", "only_right_turn", "only_straight_on", "only_u_turn"}:
            continue
        if set(rel.tags.get("except", "").split(";")) & {"motorcar", "motor_vehicle", "vehicle"}:
            continue
        members = {(m.role, m.type): m.ref for m in rel.members}
        if len(rel.members) != 3:
            continue
        start = road_ids.get(members.get(("from", "w")))
        end = road_ids.get(members.get(("to", "w")))
        via = node_ids.get(members.get(("via", "n")))
        if None not in (start, via, end):
            result.append([start, via, end, kind.startswith("only_"), kind.endswith("u_turn")])
    return result


def build(source, bounds, city="Atlanta", state="GA"):
    west, south, east, north = bounds
    coords, ids, places = {}, {}, {}
    points, roads, road_ids = [], [], {}
    areas = defaultdict(list)

    def index(tags, point):
        name = tags.get("name", "")
        number, street = tags.get("addr:housenumber"), tags.get("addr:street")
        address = f"{number} {street}" if number and street else ""
        if not (name and any(k in tags for k in ("amenity", "tourism", "leisure",
                                                "shop", "office", "railway", "building"))):
            name = ""
        if name or address:
            key = name or address
            subtitle = address if name and address else f"{city}, {state}"
            places.setdefault((key, subtitle), [key, subtitle, point])

    def node_id(ref):
        if ref not in ids:
            ids[ref] = len(points)
            points.append(coords[ref])
        return ids[ref]

    def inside(loc):
        return loc.valid() and west <= loc.lon <= east and south <= loc.lat <= north

    nodes = osmium.FileProcessor(source, osmium.osm.NODE)
    for node in nodes.with_filter(osmium.filter.KeyFilter("name", "addr:housenumber")):
        if inside(node.location):
            index(node.tags, [round(node.lon, 6), round(node.lat, 6)])
    ways = osmium.FileProcessor(source).with_locations("sparse_mem_array")
    for way in ways.with_filter(osmium.filter.EntityFilter(osmium.osm.WAY)):
        if not way.tags or not way.nodes or not inside(way.nodes[0].location):
            continue
        refs = []
        for node in way.nodes:
            if not inside(node.location):
                break
            refs.append(node.ref)
            coords[node.ref] = [round(node.lon, 6), round(node.lat, 6)]
        if len(refs) < 2 or len(refs) != len(way.nodes):
            continue
        tags = way.tags
        if way.is_closed() and len(refs) >= 4:
            ring = [coords[n] for n in refs]
            kind = land_type(tags)
            if kind:
                areas[kind].append(ring)
            index(tags, [round(sum(axis) / (len(ring)-1), 6) for axis in zip(*ring[:-1])])
        info = road_info(tags)
        if info:
            road_ids[way.id] = len(roads)
            roads.append([tags.get("name", tags.get("ref", "")), *info,
                          [node_id(n) for n in refs]])
    return {"bounds": bounds, "points": points, "roads": roads,
            "areas": areas, "places": list(places.values()), "turns": turns(source, road_ids, ids)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pbf")
    parser.add_argument("--city", default="Atlanta")
    parser.add_argument("--state", default="GA")
    parser.add_argument("--bounds", type=float, nargs=4, default=ATLANTA)
    target = parser.add_mutually_exclusive_group()
    target.add_argument("--out", type=Path)
    target.add_argument("--register", metavar="ID", help="Add a new pack to the Pilo catalog")
    args = parser.parse_args()
    if args.register is not None:
        key = args.register
        catalog = Path("data/regions.json")
        entries = json.loads(catalog.read_text(encoding="utf-8"))
        if not re.fullmatch("[a-z0-9-]+", key) or key in {"usa", "regions"}:
            parser.error("Use lowercase letters, digits or hyphens for a new region ID.")
        args.out = catalog.with_name(key + ".json")
        if key in entries or args.out.exists():
            parser.error("Region already exists. Use --out to explicitly rebuild a pack.")
        entries[key] = dict(name=args.city, state=args.state, bounds=args.bounds, examples=[])
    if args.out is None:
        if args.bounds != ATLANTA or args.city != "Atlanta" or args.state != "GA":
            parser.error("Specify --out or --register for a different map.")
        args.out = Path("data/atlanta.json")
    west, south, east, north = args.bounds
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        parser.error("Expected valid west, south, east and north coordinates.")
    result = build(args.pbf, args.bounds, args.city, args.state)
    if not result["roads"]:
        parser.error("No roads in these bounds.")
    for name, values in result.items():
        print(name, len(values))
    args.out.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    if args.register:
        temp = catalog.with_suffix(".tmp")
        temp.write_text(json.dumps(entries, indent=2) + "\n", encoding="utf-8")
        temp.replace(catalog)
