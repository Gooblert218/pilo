# Atlanta region

The bundled file is an edited OpenStreetMap database. © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). This database is made available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Individual contents remain subject to their respective rights.

The source was Geofabrik's Georgia, USA extract dated 2026-12-16. The area spans longitude −84.460 to −84.313 and latitude 33.697 to 33.843. This is a central Atlanta development region. Coverage stops at the bounding box. The importer drops ways that cross the boundary and does not assemble multipolygon or restriction relations.

## Rebuild from the repository root

Use a local Python environment with the packages in `tools/requirements.txt`. The install below is confined to this checkout.

```powershell
python -m pip install --target .tools/python -r tools/requirements.txt
$env:PYTHONPATH = ".tools/python"
curl.exe -fL https://download.geofabrik.de/north-america/us/georgia/georgia-latest.osm.pbf -o .tools/georgia.osm.pbf
python tools/build_region.py .tools/georgia.osm.pbf
```

The latest extract changes over time. Stop the server before replacing a live map, then restart it. Rebuild the native style with `python tools/native_style.py`. To experiment with another Georgia area, pass `--bounds WEST SOUTH EAST NORTH --out .tools/sample.json` to the importer. The preview has Atlanta-specific labels and examples.

## Format

All coordinates use [longitude, latitude]. Road entries store street label, display rank, estimated mph, forward mode mask, backward mode mask and ordered point indices. The mask bits are 1 for car, 2 for bicycle and 4 for foot. Place entries store label, address or locality and a coordinate. Area arrays are closed rings by type. The importer keeps a subset of OSM tags, approximates polygon locations and uses simplified access and speed defaults.
