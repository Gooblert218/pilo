# Address data

The default server needs no separate import. It looks up the latest Overture Maps address archive on first use, then reads just the requested zoom 14 tiles. The archive reader lasts until the server restarts. Restart the service periodically to pick up new releases. Set `PILO_OVERTURE` to an HTTPS address PMTiles archive to pin a release, or to `off` to use only the existing server index. Set `PILO_CENSUS` to an alternative one-line address endpoint or `off` to disable Census lookups. Photon is configured separately.

## Import local coverage

Build with `cargo build --release --locked`. Run the following commands from the project root. Bounds are longitude and latitude in west, south, east, north order. Start with a small area. Each live import pages through a provider's public GIS service. For large imports, use a published bulk download.

```sh
python tools/import_addresses.py nad --bounds -77.051 38.882 -77.025 38.906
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
| `fulton` | [Fulton County GIS](https://www.arcgis.com/home/item.html?id=b30f7e20983943c1ae7dbd4571bd8c12) | Active addresses in Georgia |
| `honolulu` | [City and County of Honolulu](https://www.arcgis.com/home/item.html?id=4bf5dd99da99468e99391011303282ea) | Address points in Hawaii |
| `hughes` | [Hughes County and District III](https://gis.districtiii.org/server/rest/services/HUGHES_COUNTY_WEB_LAYERS/MapServer/29) | Address points in South Dakota |
| `nh` | [NH GRANIT](https://nhgeodata.unh.edu/nhgeodata/rest/services/CAD/ParcelMosaic/MapServer/0) | New Hampshire parcel points |
| `ingham` | [Ingham County](https://services1.arcgis.com/pNPbgWy7hpfFGWoZ/ArcGIS/rest/services/Tax_Parcel/FeatureServer/0) | Michigan parcel centers |
| `dauphin` | [Dauphin County Tax Assessment](https://services2.arcgis.com/EEtiX55QzkHKYQKY/arcgis/rest/services/DC_Parcels/FeatureServer/0) | Pennsylvania parcel centers for reference |
| `oklahoma` | [Oklahoma County Assessor](https://services8.arcgis.com/euhkr1dAJeQBIjV0/arcgis/rest/services/TaxParcelsPublics_view/FeatureServer/0) | Oklahoma parcel centers |
| Local GIS example | [South Carolina via OpenAddresses](https://github.com/openaddresses/openaddresses/blob/master/sources/us/sc/statewide.json) | NG911 street addresses |

Regional imports are local additions. A fresh checkout starts with the on-demand provider. The app keeps data outside Git in `.pilo/addresses.sqlite`. The database grows as users view new areas. Monitor disk space on a shared server. Fetched tiles become eligible for refresh after 14 days. Device caches may hold earlier results until refreshed. Stored routes retain their chosen coordinates.

Use the map's **Address sources** link to view the server's credit list. Source terms vary. Check attribution, redistribution and use restrictions for each source before publishing a database or operating a public service. The repository contains code for importing data and no national database dump.
