# Pilo

Pilo is a mobile-first navigation app in development. Pilo uses one OpenStreetMap map across the US. It chooses the on-device Rust planner when local data covers the stops and a remote planner for wider coverage. The selected trip and nearby map tiles are saved on the device.

**Use for desk or passenger testing only.** Pilo has not been field validated. Access restrictions, turn guidance, lanes and speed limits can be incomplete or wrong. Keep a trusted navigation option available.

## Run locally on Windows

Double-click **Start Pilo.cmd** in this checkout. Leave the terminal open while using the app. The launcher reuses an existing instance if one is running. Restart the service after changing Rust code, web files or map packs. At startup Pilo gives the current web files a shared version so the browser can update them together without clearing saved trips.

Alternatively, run `cargo run --release --locked` from the repository root with a Rust 2024 toolchain and a working C compiler and linker. The first build downloads dependencies. There is no Node build, system service or separate database to install.

Open [Pilo on this computer](http://127.0.0.1:4317/). The default listener is local to this machine. A separate phone needs a reachable HTTPS deployment for GPS and offline browser storage.

## Plan and follow a trip

1. Pan the map, use the locate control, or reopen a route from **Saved trips**. The first view is Atlanta. House numbers appear at zoom 16 and above where available. Tap a labeled home to choose it. At street zoom the web map highlights a destination building when its footprint contains the address point.
2. Enter a destination, choose a result and select Drive, Bike or Walk. Pilo suggests saved stops and local matches. Submitting a broader search sends it to the search service. Include a city and state, paste latitude and longitude, or choose a point on the map. Use **Navigate from my location** to get directions from GPS. For a preview from elsewhere, fill in the starting point.
3. Add up to ten intermediate stops. Pilo keeps the endpoints fixed and optimizes the order of the intermediate stops. Pick a route and check for **Map saved offline** before leaving coverage. Press **Start navigation** to follow your current position. If you start away from your planned origin, Pilo recalculates from your location.
4. The navigation view shows the next maneuver, arrival time and distance remaining. The 2D map zooms closer near turns and widens at cruising speed. Drag to suspend following and tap the locate control to resume. After at least three consecutive accurate fixes off route spanning four seconds, Pilo attempts a new plan through the remaining stops. **End trip** stops the foreground location watch. Locking the device or closing the app can interrupt tracking.

On the web, the speaker uses an installed English voice. The microphone listens for one confirmed command, such as “navigate to Fox Theatre”, “zoom in”, “report traffic” or “end trip”. Browser speech recognition may send audio to a speech service.

Share a link with someone who can access the same Pilo server, or export a GPX track. Links encode the region, stops, mode and route choice and recalculate on open. Anyone with the link or file can read the locations. A localhost link resolves on the recipient's own machine.

### Driving and arrival

On the web, open **Saved trips → Navigation settings** or tap the gear during navigation. Choose **System**, **Day** or **Night** and optionally highlight speeds above the mapped limit. Speed comes from GPS. Pilo shows a limit only when it can match the road to a fixed limit in [Overture transportation data](https://docs.overturemaps.org/schema/reference/transportation/segment/). Set `PILO_TRANSPORT=off` to disable server lookups. The web app tries to save limit data after the main route map. Lane arrows appear near a maneuver when the [OSRM route](https://project-osrm.org/docs/v5.24.0/api/) supplies lane guidance. The city pack planner has no lane data.

Select a destination and tap **Choose arrival point** to mark a driveway, entrance or parking spot within 1 km. The route uses the chosen pin. Saved web trips and shared links retain both coordinates so you can restore the original. If the route ends at least 20 m from the pin, the web app shows the gap.

Use **USGS aerial** in the web arrival editor to check an entrance against [aerial imagery](https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer). This optional view requests tiles for the area on screen and requires connectivity. Imagery can be dated or misaligned. Map services and data available from U.S. Geological Survey, National Geospatial Program.

## US street addresses

Enter a house number and street, then add the city, state or ZIP to narrow the results. Typing searches saved address tiles, stops, local packs and the Pilo server's address index. Submit the search to look beyond the indexed area. The result list keeps local matches. **Estimated** identifies a location interpolated along a street or derived from a parcel. A mapped point may still be some distance from the driveway, entrance or legal access road. Multiple units at one street address share a label.

The server reads [Overture Maps addresses](https://docs.overturemaps.org/guides/addresses/) on demand for US areas, including Alaska and Hawaii. It retrieves individual [PMTiles](https://docs.overturemaps.org/examples/overture-tiles/) sections, indexes them in SQLite and reuses them for future searches. Where coverage is sparse, the server can query regional GIS services for a small area. Availability varies by provider. A tilde before a number marks a parcel estimate. The server can also ingest [USDOT National Address Database](https://www.transportation.gov/gis/national-address-database) and local GIS records. See the [address data guide](data/addresses.md) for imports, attribution and refresh behavior.

Building outlines are independent of address points. At zoom 15 and above Pilo adds [Overture footprints](https://docs.overturemaps.org/guides/buildings/) from sources other than OpenStreetMap below the existing buildings. On the web, Pilo positions a number inside its containing footprint when the match is clear. If the house is missing or two buildings overlap, the label stays at the recorded point. Choosing a label always uses the original address for routing.

## Saved trips and connectivity

The web app saves stops, the selected path, arrival indices and turns in IndexedDB. Pilo fetches up to two tiles at a time in the background, prioritizing the start. It interpolates between vertices, covers a margin around the car and reuses tiles across trips. Street tiles take priority, followed by addresses and supplemental building outlines at stops and along the route. The same address buckets serve map labels and offline search. An area can be saved even where the source has no house numbers.

- **Map saved offline** means Pilo saved the planned street-level strip and common label glyphs. The overview, other zoom levels and side trips can require additional tiles. The service worker stores the app shell for subsequent offline launches on the same origin.
- **Partial map** means some map detail is missing. A dropped connection, long trip, provider limit or storage pressure can cause this. The path and instructions are stored separately. Reopen a saved trip while connected to fill missing tiles. Pilo also retries interrupted downloads after reconnection.
- **Saved trips** lists up to 12 routes. The current trip gets a slot and frequently driven trips take priority over older previews. The web cache targets 120 MB of vector tiles, plus trip records, app assets and local routing packs. Recently used tiles are shared across trips and checked for freshness after 14 days. The device can evict browser storage.
- Open **Saved trips** to disable automatic saving, clear stored trips and tiles, or manage accounts. Saved trips can contain home and work coordinates. Clearing them leaves city routing data and account state intact.

Search and routing work locally in downloaded parts of **Atlanta, Decatur, Savannah, Washington DC and Honolulu**. Local routes offer Fastest, Shortest and Quieter roads. If a trip spans packs, Pilo requests a route from OSRM. For two stops it may return up to two alternatives. Outside downloaded routing coverage, GPS guidance along a saved route works offline, but a new route or detour generally requires connectivity.

Pilo checks installed routing packs on startup, hourly and after reconnecting. It skips known slow or data-saver connections. Downloads must match the server's byte count and SHA-256 hash before replacing a cached pack. See [map sources and adding cities](data/README.md).

## Online services and privacy

Numbered address suggestions can send partial text to your Pilo server. The web app includes another stop or the map center rounded to 0.01 degrees to rank nearby matches. The suggestion endpoint only searches its local index. Submitted numbered searches can also reach the [US Census Geocoder](https://geocoding.geo.census.gov/geocoder/Geocoding_Services_API.html). Pilo uses the returned location to look for a nearby matching point. An interpolated street range alone never supplies house labels. Overture tile requests and regional GIS bounding boxes can reveal the area in view or along a route. GIS tile requests contain no typed search text. The shared server index contains locations from fetched tiles and explicit imports and persists after a phone clears its own saved data.

Pilo serves a local style. Its Rust server retrieves [OpenFreeMap](https://openfreemap.org/) tiles and font ranges for the areas you view or save. Tile requests can reveal the route area. Background downloads stop at conservative thresholds below the [provider limits](https://openfreemap.org/tos/). The server identifies Pilo and limits concurrent tile and font requests to four.

The Rust server forwards submitted queries to [Photon](https://github.com/komoot/photon#demo-server) and coordinates for remote planning and rerouting to [FOSSGIS OSRM](https://routing.openstreetmap.de/about.html). Routing requests can be logged there. Pilo does not stream every GPS fix to the router. The private development server spaces search and routing requests by at least 1.1 seconds. Use your own routing and search infrastructure before operating at scale. Set these environment variables to base URLs for the respective services. The routing bases must each point to an OSRM instance configured for the specified mode.

| Variable | Default |
| --- | --- |
| `PILO_PHOTON` | `https://photon.komoot.io` |
| `PILO_OSRM_CAR` | `https://routing.openstreetmap.de/routed-car` |
| `PILO_OSRM_BIKE` | `https://routing.openstreetmap.de/routed-bike` |
| `PILO_OSRM_FOOT` | `https://routing.openstreetmap.de/routed-foot` |

The US coordinate filters use approximate bounds for the contiguous states, Alaska and Hawaii. Network connectivity, available roads, maximum route sizes and provider coverage affect results. Remote alternatives are provider recommendations. Pilo has no commercial live traffic feed.

## Accounts and road reports

Planning is available to guests. Open **Saved trips** to register or sign in. Guest reports stay on the device. Signed-in reports share a category and location with other users of this server and map. Accounts, Argon2 password hashes, session digests and reports are stored in `.pilo/community.sqlite`. Keep that directory private.

Use the yellow report button for traffic, crashes, police or road work. The web client refreshes the feed every 30 seconds when active and connected. Reports expire after 30 minutes. Select a marker to confirm or clear it. Nearby reports also appear during a trip. A map shows up to 64 active reports.

Signed-in web users can select **Suggest a map correction** from the report menu. The server records the account, coordinates, category, note and time in the private `corrections` table in `.pilo/community.sqlite` for operator review. Suggestions stay out of the traffic feed and do not change the map automatically. The server removes entries older than 90 days at startup.

In city packs, traffic increases estimated car travel time within 120 m. **Account for obstacles** penalizes nearby road nodes within 75 m for the chosen preview. Quieter roads uses road classes as an estimate. Different objectives may share a path. The model omits signals, hills, queues, lanes and direction-specific effects. Online reports are advisory and do not modify OSRM costs.

## Server and deployment

The Rust service hosts the web app, `GET /versions`, `GET /packs/{id}`, `POST /api` for offline pack queries on the server, `POST /national` for online search and routing, and `POST /community` for accounts and reports. The browser runs downloaded city queries in a WebAssembly worker. MapLibre uses the device cache backed by `GET /tiles/{z}/{x}/{y}` and `GET /glyphs/{range}`. A canvas fallback can show local streets on browsers without WebGL.

The default bind address is `127.0.0.1` and port is `4317`. Override with `PILO_BIND` and `PILO_PORT`. Use an authenticated private network and a trusted HTTPS reverse proxy in front of the server. Set `PILO_SECURE_COOKIES=1` behind HTTPS. Avoid logging requests with trip or account data. Keep the service private until there is abuse protection, moderation, operational monitoring and account recovery.

An optional container definition runs as a non-root user with secure cookies enabled. The example publishes the port only on the host loopback interface. It still requires a private HTTPS proxy for phone access.

```sh
docker build -t pilo .
docker run --rm -p 127.0.0.1:4317:4317 -v pilo-data:/app/.pilo pilo
```

## Native iOS

See the [iPhone setup and security guide](ios/SETUP.md) and [integration plan](ios/PLAN.md). The native app starts in Light mode. Choose Night manually in Saved trips. Nearby search combines saved stops, offline places, address matches and online businesses.

On a Mac with Xcode, Rust via rustup, Python 3 and XcodeGen, run `sh ios/prepare.sh` from the repository root. Open `ios/Pilo.xcodeproj`, allow Swift Package Manager to fetch [MapLibre Native](https://github.com/maplibre/maplibre-gl-native-distribution), and choose a simulator matching the Mac architecture. Device signing and a production bundle identifier still need configuration.

The SwiftUI target bundles five routing packs and local styles including buildings. Configure **Saved trips → Pilo server** with a reachable HTTPS URL for nationwide map tiles, search and routing. The simulator can use the Mac's loopback server. Pilo chooses the appropriate graph from the trip's coordinates. The app saves recent and frequent trip geometry to Application Support and preloads route tiles into MapLibre's ambient cache. iOS can evict map tiles. Native compilation, signing and on-device validation are outstanding.

## Builds and checks

The built WebAssembly module is checked in. Regenerate it when changing the Rust planner.

```powershell
rustup target add wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown --lib --no-default-features
Copy-Item target/wasm32-unknown-unknown/release/pilo.wasm web/planner.wasm -Force
```

Run from the repository root.

```sh
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --lib --no-default-features
cargo build --release --locked
python tests/community.py
python tests/national.py
python tests/addresses.py
node --test tests/footprints.mjs tests/navigation.mjs
```

The API tests start temporary loopback servers with isolated databases. The national test uses local upstream fixtures. With Python Playwright, Chromium and Pilo running on port 4317, run the following.

```sh
python tests/browser.py
python tests/upgrade.py
python tests/mobile.py
python tests/national_mobile.py
python tests/cache.py
python tests/performance.py
```

The browser checks cover sharing, GPX, touch, GPS fixtures, route deviation, offline reloads and loss of service during a US trip. The drag benchmark measures animation frame spacing with blank fixture tiles to avoid automated downloads from public services. Physical phones still need profiling and field validation.

## Licensing

The repository is private. A code license is still to be selected. Check app icon rights before publication. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) via [Geofabrik](https://download.geofabrik.de/north-america/us.html). Online maps use [OpenFreeMap](https://openfreemap.org/) and [OpenMapTiles](https://openmaptiles.org/). [MapLibre GL JS](web/vendor/LICENSE.txt), [DM Sans](web/DM-Sans-LICENSE.txt) and [Lucide](web/Lucide-LICENSE.txt) retain their own licenses.
