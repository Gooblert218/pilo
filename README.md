# Pilo

Pilo is a mobile-first navigation prototype for Georgia, USA. It starts with an example trip from Georgia Aquarium to Piedmont Park. Search and planning run on your device.

**For desk and passenger testing only.** This build lacks full turn and access restrictions, lane guidance and field validation. It can suggest unsuitable roads. Do not rely on it for driving.

## Run on Windows

Double-click **Start Pilo.cmd** from the project folder. Keep the terminal open while using Pilo. Close it to stop the local service. If another instance is already running, the launcher opens that instance. Restart it after changing Rust code or replacing map packs.

Alternatively, use a Rust 2024 toolchain and a working C compiler and linker from the repository root.

```sh
cargo run --release --locked
```

Open [Pilo on this computer](http://127.0.0.1:4317/). No Node build, administrative privileges or external database are required. The first build on a new machine needs Cargo dependencies. The server binds to loopback only. A phone cannot open the PC's loopback address. A private HTTPS deployment is needed to use the web build on a separate phone. No external hosting is configured.

## Try the web app

- Choose **New route** or edit a location. Try **225 Baker St** and **Fox Theatre**. Pick Drive, Bike or Walk, then optionally add up to ten intermediate stops. The planner optimizes their order between the fixed endpoints. On small screens, tap or swipe the sheet handle to see more map.
- Compare **Fastest**, **Shortest** and **Quieter roads**. Road classes estimate traffic exposure. Active traffic reports increase estimated car travel time nearby. Different objectives can return the same path. Time estimates omit signals, queues, stops and hills.
- **Start simulation** previews a route at 60×. **GPS** asks for foreground location access, replans from the current fix and checks for three consecutive off-route fixes before recalculating. Drag to suspend following and use the locate button to resume. GPS access stops when you end the test. Closing the app or locking the screen can interrupt tracking.
- The speaker uses an installed English voice. The microphone listens for one command after confirmation, such as “navigate to Fox Theatre”, “zoom in”, “report traffic” or “end trip”. Browser speech recognition can require connectivity and may send audio to a third party.
- Share a route link with someone running Pilo at the same origin. The link contains your stops, region, mode and preference. It recalculates the route on open. Use the download button or **GPX** for a portable file with exact waypoints and the selected track. Anyone with the file or link can read the locations.

## Regions and offline operation

Open the city menu to select **Atlanta**, **Decatur** or **Savannah**. Only one pack is required to start. Each downloaded pack is retained in browser storage until cleared or evicted. The service worker stores the web app after the first successful online launch. Reopen the same origin to use it offline. Each trip stays inside one pack.

The app checks installed pack versions at startup, hourly and after reconnecting. Automatic checks skip known data-saver and slow connections. Updates use the server's SHA-256 digest and byte count before replacing the cache and apply on reopen. During GPS use, optional nearby downloads can fetch another supported pack when a position enters its bounds. Switching regions ends the trip. The server operator supplies updated extracts and restarts Pilo. See [map provenance and rebuilding](data/README.md).

## Accounts and road reports

No account is required to plan. The city menu offers optional registration and sign-in on the current Pilo server. Guest and simulation reports stay on the device. Signed-in reports share a location and category with other users on the same server. The server stores accounts, hashed sessions and reports under the ignored `.pilo/` directory. Keep this directory private.

Use the yellow button to report traffic, a crash, police or road work. Other sessions refresh every 30 seconds when connected. Reports expire after 30 minutes. Select a marker to confirm or clear it. Nearby reports also appear during a trip. **Account for obstacles** applies separately to each preview and penalizes road nodes within 75 m. Traffic reports affect car time estimates within 120 m. Neither radius identifies a particular lane or direction. New reports do not automatically divert an active trip.

The feed is a development service. There is no commercial live traffic provider. Public operation needs deployment hardening, moderation, abuse controls and an account recovery process.

## Architecture and builds

- `src/graph.rs` builds a directed graph, indexes coordinates in cells, and snaps to the nearest node in the largest strongly connected component per mode within 450 m. Snaps may cross barriers. Restricted approaches get distinct search states. Dijkstra computes directed leg costs and `src/tour.rs` optimizes intermediate stops with dynamic programming.
- `src/search.rs` implements a prefix index with street abbreviation normalization. Search is limited to mapped entries without house-number interpolation.
- `web/planner-worker.js` runs the Rust library as WebAssembly. `web/map-worker.js` indexes features in spatial cells, renders a larger area than the viewport and transfers bitmaps. The UI moves the cached map during gestures and draws the route separately.
- `src/main.rs` serves assets, pack versions and the optional community API. The older Atlanta-only HTTP planner initializes only if requested. The web app keeps planning local.

The repository contains the built WebAssembly module so a regular launch needs no cross-compilation. Rebuild it after changing the Rust engine.

```powershell
rustup target add wasm32-unknown-unknown
cargo build --locked --release --target wasm32-unknown-unknown --lib --no-default-features
Copy-Item target/wasm32-unknown-unknown/release/pilo.wasm web/planner.wasm -Force
```

## Native iOS

On a Mac with Xcode, Rust via rustup, Python 3 and XcodeGen, run `sh ios/prepare.sh` at the repository root. Open `ios/Pilo.xcodeproj`, allow Swift Package Manager to fetch [MapLibre Native](https://github.com/maplibre/maplibre-gl-native-distribution), and choose a simulator matching the Mac's architecture. Rebuild after Rust, map or project changes. Device signing and a production bundle identifier still need configuration.

The SwiftUI client uses the Atlanta pack and shared Rust engine. It has initial foreground location, spoken street names, stop sharing and local report controls. The multi-region, community, voice-command, simulation and automatic rerouting workflows are in the web client. The iOS target has not been built or tested on a Mac.

## Checks

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --locked
cargo build --locked --lib --no-default-features
cargo build --release --locked
python tests/community.py
```

The community test uses a temporary database and a separate local port. With Python Playwright, Chromium and Pilo running on port 4317, run the following. The first test writes a sample route to a temporary browser context's clipboard.

```sh
python tests/browser.py
python tests/mobile.py
python tests/performance.py
```

The mobile test uses emulated touch, CPU throttling, simulated GPS and an offline reload. The performance script measures animation-frame intervals during a scripted drag. These checks do not substitute for profiling physical phones.

## Licensing

The repository is private. A code license has not been selected. Check rights to the app icon before publication. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), via [Geofabrik](https://download.geofabrik.de/north-america/us/georgia.html). [DM Sans](web/DM-Sans-LICENSE.txt) and [Lucide](web/Lucide-LICENSE.txt) retain their own licenses.
