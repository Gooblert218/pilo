# US city packs

Each pack is an edited OpenStreetMap database. © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright). This database is made available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Individual contents remain subject to their respective rights.

The [catalog](regions.json) contains boundaries and suggested searches. Atlanta, Decatur and Savannah use Geofabrik's Georgia, USA extract dated 2026-12-16. Washington uses the District of Columbia extract and Honolulu uses the Hawaii extract downloaded on 2026-12-17. All sources are available from [Geofabrik](https://download.geofabrik.de/north-america/us.html).

Coverage stops at each bounding box. The importer drops ways that cross the boundary. It handles common unconditional car restrictions with one via node. It omits conditional and via-way restrictions and multipolygon relations.

## Rebuild from the repository root

Use a local Python environment with the packages in `tools/requirements.txt`. The install below is confined to this checkout.

```powershell
python -m pip install --target .tools/python -r tools/requirements.txt
$env:PYTHONPATH = ".tools/python"
curl.exe -fL https://download.geofabrik.de/north-america/us/georgia-latest.osm.pbf -o .tools/georgia.osm.pbf
python tools/build_region.py .tools/georgia.osm.pbf
python tools/build_region.py .tools/georgia.osm.pbf --bounds -84.331 33.724 -84.24 33.821 --city Decatur --out data/decatur.json
python tools/build_region.py .tools/georgia.osm.pbf --bounds -81.147 32.024 -81.052 32.101 --city Savannah --out data/savannah.json
curl.exe -fL https://download.geofabrik.de/north-america/us/district-of-columbia-latest.osm.pbf -o .tools/dc.osm.pbf
curl.exe -fL https://download.geofabrik.de/north-america/us/hawaii-latest.osm.pbf -o .tools/hi.osm.pbf
python tools/build_region.py .tools/dc.osm.pbf --city Washington --state DC --bounds -77.062 38.876 -76.984 38.926 --out data/washington.json
python tools/build_region.py .tools/hi.osm.pbf --city Honolulu --state HI --bounds -157.889 21.248 -157.797 21.34 --out data/honolulu.json
```

The latest extract changes over time. Stop the server before replacing a live map, then restart it. Rebuild the native style with `python tools/native_style.py`.

## Add an offline area

Start with a city-sized bounding box and its state extract. For example, the command below creates a new test pack in central Washington and registers it with the server. Use a unique lowercase ID. Replace the bounds with west, south, east and north in decimal degrees.

    python tools/build_region.py .tools/dc.osm.pbf --city "National Mall" --state DC --bounds -77.056 38.883 -77.008 38.897 --register national-mall

The importer rejects an existing ID. To rebuild, use --out with the existing pack path and keep the catalog bounds synchronized. Suggested place names can be added in the catalog. Check route connectivity and peak memory before expanding coverage. Statewide or countrywide graphs do not fit the current city pack model. Restart the server and regenerate iOS resources after changes.

## Format

All coordinates use [longitude, latitude]. Road entries store street label, display rank, estimated mph, forward mode mask, backward mode mask and ordered point indices. The mask bits are 1 for car, 2 for bicycle and 4 for foot. Place entries store label, address or locality and a coordinate. Area arrays are closed rings by type. The importer keeps a subset of OSM tags, approximates polygon locations and uses simplified access and speed defaults.

Each entry in `turns` stores the incoming road index, via node index, outgoing road index, an only-turn flag and a U-turn flag. The default for older packs is an empty list.
