# Address data

The default server needs no separate import. It looks up the latest Overture Maps address archive on first use, then reads just the requested zoom 14 tiles. The archive reader lasts until the server restarts. Restart the service periodically to pick up new releases. Set `PILO_OVERTURE` to an HTTPS address PMTiles archive to pin a release, or to `off` to use only the existing server index. Set `PILO_CENSUS` to an alternative one-line address endpoint or `off` to disable Census lookups. Photon is configured separately.

## Shared coverage and offline use

A phone only needs street, address and building tiles for the current view and saved routes. The server can prepare a frequently used area before the first search, including on a new installation. After building the release binary, run this example from the project root.

```sh
target/release/pilo cache-addresses -84.075 34.300 -84.060 34.310
```

The command takes west, south, east and north bounds, checks up to 256 zoom 14 tiles sequentially and reuses fresh entries on subsequent runs. Counts include full intersecting tiles. Empty tiles are possible. Repeat after a provider error. For a large deployment, load bulk state and county exports into a staging index, check known public addresses, and swap it in with the server stopped. The index is shared across users. No national download is required on devices.

When the primary archive returns fewer than 256 records and there is no dense local import, Pilo can check up to three regional layers whose bounds intersect the tile. It also tries them on a primary outage with no cached data. The server sends a tile rectangle and field selection. It limits regional work to seven seconds and six pages per source. The compiled directory contains 596 candidate layers in 46 states. These are possible sources, not a guarantee of coverage or availability. A tile with many records can still miss one neighborhood.

Set `PILO_REGIONAL=off` to disable live GIS queries. For public deployments, use reviewed bulk exports and keep live regional calls disabled unless the providers allow the usage and traffic. `PILO_OVERTURE=off` disables both kinds of upstream address tile requests. Submitted searches can still use Census and Photon. A few regional sources return parcel estimates. Pilo marks those with a tilde on the map and **Estimated parcel** in search.

The address directory is generated from [OpenAddresses source metadata](https://github.com/openaddresses/openaddresses/tree/f7a4bd7188d4a78e698a99fd75b64d9ed94f5a4c) and [Census 2024 county boundaries](https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_county_500k.zip), plus explicit mappings for selected agencies. To refresh, install pyogrio and shapely in a local Python environment and run `python tools/address_sources.py openaddresses.tar.gz cb_2024_us_county_500k.zip`. Review the generated URLs, mappings, attribution and data licenses before rebuilding. The metadata license does not grant rights to redistribute underlying government data.

To check an installation, start Pilo on the default port and run `python tools/check_coverage.py`. This live check populates the server cache and requests one sample area per state. It reports address points, parcel estimates and the size of the supplemental building tile separately. It does not measure the proportion of homes covered.

Run `python tools/check_coverage.py --local` from the project root for an offline audit of the existing server cache. It lists tiles with no address points or only estimates, including the center of each tile. Empty tiles can contain water or undeveloped land. Treat the list as a starting point for review and keep it private because it can reveal areas people have visited.

## Building outlines

Pilo reads the [Overture building archive](https://docs.overturemaps.org/guides/buildings/) separately. Set `PILO_BUILDINGS` to an HTTPS building PMTiles archive to pin the release, or to `off` to disable the supplement. The server strips attributes and skips OSM geometry, building parts and underground features. It caches up to 512 stripped tiles or 16 MB in memory. Existing street tiles continue to render independently. OpenStreetMap and Overture can have different release dates, and imagery-derived outlines can be incomplete or outdated. A mapped structure need not be a home.

The web map only adjusts a label when the address point lies in one building. Estimates and points with no clear match keep their coordinates. The map never draws a guessed building from an address. Building geometry is independent of routing and search. See [Overture attribution and licensing](https://docs.overturemaps.org/attribution/) for the ODbL building data and address dataset terms.

## Import local coverage

Build with `cargo build --release --locked`. Run the following commands from the project root. Bounds are longitude and latitude in west, south, east, north order. Start with a small area. Each live import pages through a provider's public GIS service. For large imports, use a published bulk download.

```sh
python tools/import_addresses.py nad --bounds -77.051 38.882 -77.025 38.906
python tools/import_addresses.py forsyth --bounds -84.075 34.300 -84.060 34.310
python tools/import_addresses.py fulton --bounds -84.425 33.713 -84.415 33.723
python tools/import_addresses.py honolulu --bounds -157.89 21.27 -157.8 21.34
```

The importer also accepts a UTF-8 CSV, tab-delimited or pipe-delimited file with NAD columns or the fields `number,street,city,state,zip,lon,lat`. Preserve leading zeros, use two-letter state codes and supply coordinates in WGS 84. Include attribution for the actual dataset in the credit argument. All credits are visible to users of this server.

```sh
python tools/import_addresses.py points.csv --credit "Publisher, dataset, date and license"
```

To read an NAD or NG911 point layer from a local geodatabase, use an environment with pyogrio, pyproj and shapely. The reader converts the selected area to the source CRS and transforms returned points back to longitude and latitude. It reads the bounded selection into memory. Split large areas into smaller rectangles.

```sh
python tools/import_addresses.py StatewideAddresses.gdb --layer StatewideAddresses --bounds -81.06 33.98 -81 34.03 --credit "South Carolina Statewide Addresses via OpenAddresses, 2025-11-11"
```

The Python adapter streams records to `pilo import-addresses` as newline-delimited JSON. The binary commits every 5,000 valid rows. An interrupted import can be repeated. The index keeps one street address per normalized street key, tile and source class. Explicit address points take priority over fetched points. Parcel estimates take lower priority. Reimporting the same key skips it. To replace old bulk records, build a fresh index in a separate working directory, then switch databases with the server stopped. Retain the previous database until the new one is verified.

## Sources and limits

| Input | Provider | Location |
| --- | --- | --- |
| Default | [Overture Maps Foundation](https://docs.overturemaps.org/attribution/) including OpenAddresses and US DOT | Address points in available US tiles |
| `nad` | [US DOT](https://www.transportation.gov/mission/open/gis/national-address-database/national-address-database-nad-disclaimer) | National Address Database points |
| `forsyth` | [Forsyth County GIS](https://geo.forsythco.com/gis/rest/services/Public/Site_Addresses/MapServer/info/iteminfo) | Current Georgia site addresses. Sale requires written permission. |
| `fulton` | [Fulton County GIS](https://www.arcgis.com/home/item.html?id=b30f7e20983943c1ae7dbd4571bd8c12) | Active addresses in Georgia |
| `honolulu` | [City and County of Honolulu](https://www.arcgis.com/home/item.html?id=4bf5dd99da99468e99391011303282ea) | Address points in Hawaii |
| `hughes` | [Hughes County and District III](https://gis.districtiii.org/server/rest/services/HUGHES_COUNTY_WEB_LAYERS/MapServer/29) | Address points in South Dakota |
| `nh` | [NH GRANIT](https://nhgeodata.unh.edu/nhgeodata/rest/services/CAD/ParcelMosaic/MapServer/0) | New Hampshire parcel points |
| `ingham` | [Ingham County](https://services1.arcgis.com/pNPbgWy7hpfFGWoZ/ArcGIS/rest/services/Tax_Parcel/FeatureServer/0) | Michigan parcel centers |
| `dauphin` | [Dauphin County Tax Assessment](https://services2.arcgis.com/EEtiX55QzkHKYQKY/arcgis/rest/services/DC_Parcels/FeatureServer/0) | Pennsylvania parcel centers for reference |
| `oklahoma` | [Oklahoma County Assessor](https://services8.arcgis.com/euhkr1dAJeQBIjV0/arcgis/rest/services/TaxParcelsPublics_view/FeatureServer/0) | Oklahoma parcel centers |
| Local GIS example | [South Carolina via OpenAddresses](https://github.com/openaddresses/openaddresses/blob/master/sources/us/sc/statewide.json) | NG911 street addresses |

Regional imports are local additions. A fresh checkout starts with the on-demand provider. The app keeps data outside Git in `.pilo/addresses.sqlite`. The database grows as users view new areas. Monitor disk space on a shared server. Fetched address tiles become eligible for refresh after 14 days, or one hour if empty. Device caches may hold earlier results until refreshed. Stored routes retain their chosen coordinates.

Use the map's **Address sources** link to view the server's credit list. Source terms vary. Check attribution, redistribution and use restrictions for each source before publishing a database or operating a public service. The repository contains code for importing data and no national database dump.
