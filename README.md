# Pilo

Pilo is a mobile-first navigation app in development. The Rust planner runs on the device for downloaded cities. A separate, opt-in online map supports trips across the United States. Both modes use OpenStreetMap data.

**Use for desk or passenger testing only.** The app has no field validation, complete access and turn restrictions, verified closures or lane guidance. Keep a trusted navigation option available.

## Run locally on Windows

Double-click **Start Pilo.cmd** in this checkout. Leave the terminal open while using the app. The launcher reuses an existing instance if one is running. Restart the service after changing Rust code or map packs.

Alternatively, run `cargo run --release --locked` from the repository root with a Rust 2024 toolchain and a working C compiler and linker. The first build downloads dependencies. There is no Node build, system service or separate database to install.

Open [Pilo on this computer](http://127.0.0.1:4317/). The default listener is local to this machine. A separate phone needs a reachable HTTPS deployment for GPS and offline browser storage.

## Plan and follow a trip

1. Choose **US map** and review the online services, or open the city menu to select a downloaded area. Atlanta is the initial private map.
2. Enter a destination, choose a result and select Drive, Bike or Walk. US search runs only when submitted. Include a city and state, paste latitude and longitude, or choose a point on the map. Use **Navigate from my location** to get directions from GPS. For a preview from elsewhere, fill in the starting point.
3. Add up to ten intermediate stops. Pilo keeps the endpoints fixed and optimizes the order of the intermediate stops. Pick a route and press **Start navigation** to follow your current position. If you start away from your planned origin, Pilo recalculates from your location.
4. The navigation view shows the next maneuver, arrival time and distance remaining. Drag to suspend following and tap the locate control to resume. After three consecutive accurate fixes away from the route, Pilo attempts a new plan through the remaining stops. **End trip** stops the foreground location watch. Locking the device or closing the app can interrupt tracking.

On the web, the speaker uses an installed English voice. The microphone listens for one confirmed command, such as “navigate to Fox Theatre”, “zoom in”, “report traffic” or “end trip”. Browser speech recognition may send audio to a speech service.

Share a link with someone who can access the same Pilo server, or export a GPX track. Links encode the region, stops, mode and route choice and recalculate on open. Anyone with the link or file can read the locations. A localhost link resolves on the recipient's own machine.

## Coverage and connectivity

| Capability | Downloaded city | United States |
| --- | --- | --- |
| Map | Local canvas and offline data | MapLibre GL JS and OpenFreeMap vector tiles |
| Search | Rust prefix index on local names and addresses | Photon via the Pilo server |
| Routing | Rust graph, Dijkstra and stop ordering on device | OSRM via the Pilo server, with Rust stop ordering |
| Choices | Fastest, Shortest and Quieter roads | Suggested route and up to two alternatives when returned for two stops |
| Network loss | Local map, search, routing and rerouting continue | Existing trip geometry and GPS instructions stay in memory while the page remains open. New routes, searches and uncached tiles need service |

Available city packs cover parts of **Atlanta, Decatur, Savannah, Washington DC and Honolulu**. Trips must stay in a single pack. On the web, open each area once while connected to save it. The service worker caches the app shell. Reopen the same origin to use it offline. Browser storage can be cleared or evicted.

Pilo checks installed pack versions on startup, hourly and after reconnecting. It skips known slow or data-saver connections. Downloads must match the server's byte count and SHA-256 hash before replacing a cached pack. Reopen to use a new version. Optional nearby downloads use the current fix to check local pack bounds. Switching maps ends a trip. See [map sources and adding cities](data/README.md).

## Online services and privacy

The online map is for occasional private testing. The browser contacts [OpenFreeMap](https://openfreemap.org/) for map styles and tiles, which disclose the viewed area. The Rust server forwards submitted queries to [Photon](https://github.com/komoot/photon#demo-server) and coordinates for planning and rerouting to [FOSSGIS OSRM](https://routing.openstreetmap.de/about.html). Routing requests can be logged there. Pilo does not stream every GPS fix to the router. Switching back to a downloaded city disables online mode.

The development server spaces upstream requests by at least 1.1 seconds. Use your own routing and search infrastructure before operating at scale. Set these environment variables to base URLs for the respective services. The routing bases must each point to an OSRM instance configured for the specified mode.

| Variable | Default |
| --- | --- |
| `PILO_PHOTON` | `https://photon.komoot.io` |
| `PILO_OSRM_CAR` | `https://routing.openstreetmap.de/routed-car` |
| `PILO_OSRM_BIKE` | `https://routing.openstreetmap.de/routed-bike` |
| `PILO_OSRM_FOOT` | `https://routing.openstreetmap.de/routed-foot` |

The US coordinate filters use approximate bounds for the contiguous states, Alaska and Hawaii. Network connectivity, available roads, maximum route sizes and provider coverage affect results. Remote alternatives are provider recommendations. Pilo has no commercial live traffic feed.

## Accounts and road reports

Planning is available to guests. Open the map menu to register or sign in. Guest reports stay on the device. Signed-in reports share a category and location with other users of this server and map. Accounts, Argon2 password hashes, session digests and reports are stored in `.pilo/community.sqlite`. Keep that directory private.

Use the yellow report button for traffic, crashes, police or road work. The web client refreshes the feed every 30 seconds when active and connected. Reports expire after 30 minutes. Select a marker to confirm or clear it. Nearby reports also appear during a trip. A map shows up to 64 active reports.

In city packs, traffic increases estimated car travel time within 120 m. **Account for obstacles** penalizes nearby road nodes within 75 m for the chosen preview. Quieter roads uses road classes as an estimate. Different objectives may share a path. The model omits signals, hills, queues, lanes and direction-specific effects. Online reports are advisory and do not modify OSRM costs.

## Server and deployment

The Rust service hosts the web app, `GET /versions`, `GET /packs/{id}`, `POST /api` for offline pack queries on the server, `POST /national` for online search and routing, and `POST /community` for accounts and reports. The browser runs downloaded city queries in a WebAssembly worker and draws maps using a separate rendering worker.

The default bind address is `127.0.0.1` and port is `4317`. Override with `PILO_BIND` and `PILO_PORT`. Use an authenticated private network and a trusted HTTPS reverse proxy in front of the server. Set `PILO_SECURE_COOKIES=1` behind HTTPS. Avoid logging requests with trip or account data. Keep the service private until there is abuse protection, moderation, operational monitoring and account recovery.

An optional container definition runs as a non-root user with secure cookies enabled. The example publishes the port only on the host loopback interface. It still requires a private HTTPS proxy for phone access.

```sh
docker build -t pilo .
docker run --rm -p 127.0.0.1:4317:4317 -v pilo-data:/app/.pilo pilo
```

## Native iOS

On a Mac with Xcode, Rust via rustup, Python 3 and XcodeGen, run `sh ios/prepare.sh` from the repository root. Open `ios/Pilo.xcodeproj`, allow Swift Package Manager to fetch [MapLibre Native](https://github.com/maplibre/maplibre-gl-native-distribution), and choose a simulator matching the Mac architecture. Device signing and a production bundle identifier still need configuration.

The SwiftUI target bundles all five offline packs. It includes map selection, online planning, foreground Core Location guidance, spoken turns, off-route replanning, stop sharing and optional shared reports. Enter the HTTPS URL of your Pilo server in the US map or report sign-in dialog. A simulator can use the Mac's loopback server. Report sessions are held in memory. Browser voice commands, GPX export and automatic map downloads are web features. Native compilation, signing and on-device validation are outstanding.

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
```

The API tests start temporary loopback servers with isolated databases. The national test uses local upstream fixtures. With Python Playwright, Chromium and Pilo running on port 4317, run the following.

```sh
python tests/browser.py
python tests/mobile.py
python tests/national_mobile.py
python tests/performance.py
```

The browser checks cover sharing, GPX, touch, GPS fixtures, route deviation, offline reloads and loss of service during a US trip. The drag benchmark measures animation frame spacing on the local map. Physical phones still need profiling and field validation.

## Licensing

The repository is private. A code license is still to be selected. Check app icon rights before publication. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) via [Geofabrik](https://download.geofabrik.de/north-america/us.html). Online maps use [OpenFreeMap](https://openfreemap.org/) and [OpenMapTiles](https://openmaptiles.org/). [MapLibre GL JS](web/vendor/LICENSE.txt), [DM Sans](web/DM-Sans-LICENSE.txt) and [Lucide](web/Lucide-LICENSE.txt) retain their own licenses.
