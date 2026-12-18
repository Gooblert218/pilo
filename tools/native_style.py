"""Produce a self-contained MapLibre style from the same local region as Rust."""
import json
from pathlib import Path
import shutil

maps = Path("ios/Generated/Maps")
maps.mkdir(parents=True, exist_ok=True)


def write_style(key):
    source = Path("data", f"{key}.json")
    shutil.copyfile(source, maps / source.name)
    region = json.loads(source.read_bytes())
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

    layer("buildings", "MultiPolygon",
          [[ring] for ring in region["areas"].get("building", [])],
          {"fill-color": "#d7d1c9", "fill-outline-color": "#c5bdb3"})
    style["layers"][-1]["minzoom"] = 13

    for rank, width in enumerate([0.5, 1, 2, 3, 4, 6]):
        lines = [[region["points"][i] for i in road[-1]]
                 for road in region["roads"] if road[1] == rank]
        layer(f"road{rank}", "MultiLineString", lines, {
            "line-color": "#ffe1a0" if rank == 5 else "#ffffff",
            "line-width": ["interpolate", ["linear"], ["zoom"], 11, width / 4, 16, width * 2],
        })

    output = maps / f"{key}-style.json"
    output.write_text(json.dumps(style, separators=(",", ":")), encoding="utf-8")


if __name__ == "__main__":
    style = json.loads(Path("web/streets.json").read_bytes())
    style["sources"]["address-points"] = {
        "type": "geojson", "data": {"type": "FeatureCollection", "features": []},
    }
    index = next(i for i, layer in enumerate(style["layers"]) if layer["id"] == "numbers")
    labels = dict(style["layers"][index], id="address-labels", source="address-points")
    del labels["source-layer"]
    style["layers"].insert(index + 1, labels)
    (maps / "streets.json").write_text(json.dumps(style, separators=(",", ":")), encoding="utf-8")
    catalog = Path("data/regions.json")
    shutil.copyfile(catalog, maps / catalog.name)
    for key in json.loads(catalog.read_bytes()):
        write_style(key)
