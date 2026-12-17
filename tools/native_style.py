"""Produce a self-contained MapLibre style from the same local region as Rust."""
import json
from pathlib import Path

region = json.loads(Path("data/atlanta.json").read_bytes())
style = {"version": 8, "sources": {}, "layers": [
    {"id": "land", "type": "background", "paint": {"background-color": "#eeede9"}}
]}


def layer(name, geometry, coordinates, paint):
    style["sources"][name] = {
        "type": "geojson",
        "data": {"type": "Feature", "properties": {},
                 "geometry": {"type": geometry, "coordinates": coordinates}},
    }
    style["layers"].append({"id": name, "source": name, "paint": paint,
                            "type": "line" if "Line" in geometry else "fill"})


for kind, color in [("campus", "#e8e4ec"), ("park", "#c2e5bd"), ("water", "#9cd5fb")]:
    layer(kind, "MultiPolygon", [[ring] for ring in region["areas"].get(kind, [])],
          {"fill-color": color})

for rank, width in enumerate([0.5, 1, 2, 3, 4, 6]):
    lines = [[region["points"][i] for i in road[-1]]
             for road in region["roads"] if road[1] == rank]
    layer(f"road{rank}", "MultiLineString", lines, {
        "line-color": "#ffe1a0" if rank == 5 else "#ffffff",
        "line-width": ["interpolate", ["linear"], ["zoom"], 11, width / 4, 16, width * 2],
    })

output = Path("ios/Generated/style.json")
output.parent.mkdir(exist_ok=True)
output.write_text(json.dumps(style, separators=(",", ":")), encoding="utf-8")
