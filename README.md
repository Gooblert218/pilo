# Pilo

Pilo is an offline route planner for central Atlanta, Georgia. The Windows preview starts with a trip from Georgia Aquarium to Piedmont Park. Select **New route** to search the included map. No account, API key or external map server is required.

This is a development build for testing routes at a desk. **Do not use it for real driving.** It simulates progress along a line. It has no GPS guidance, live road closures, lane data or turn-restriction handling.

## Run on Windows

Double-click **Start Pilo.cmd** in this folder. Leave the console open while using the app. Close it to stop Pilo.

The launcher uses the Rust installation on your PATH. On a fresh checkout the first build needs internet access for Cargo packages. This workspace already has those packages cached. The launcher checks for a running instance first. Restart it after Rust changes.

From a terminal with a working Rust 2024 toolchain and linker, run the following from the repository root.

```sh
cargo run --locked --release
```

Open [the local app](http://127.0.0.1:4317/). The server listens only on loopback. No Node build or database is required.

## Try a trip

1. Select either location and type a place or address, such as **225 Baker St** or **Fox Theatre**. Pick a match. Choose Drive, Bike or Walk.
2. Add up to ten intermediate stops. Pilo updates three previews automatically and optimizes the order between your fixed start and destination. The stop numbers on the map follow the selected route.
3. Compare **Fastest**, **Shortest** and **Quieter roads**. The last uses road classes to estimate exposure to busy roads. Times use typical moving speeds and omit signals, queues, slopes and stops. Different objectives can produce the same path.
4. Select the yellow warning button to place a local report. Tap its marker to confirm or remove it. **Account for obstacles** applies separately to the selected preview. It penalizes road nodes within 75 meters of reports. Replan after a simulation to apply new reports. Reports disappear on reload.
5. **Start simulation** plays the path at 60× estimated speed. Street names can be spoken if the browser has an offline English voice. Share copies or sends a local link containing the stops, mode and preview. Open it on a machine running the same Pilo build. Reports and avoidance settings stay local. Anyone with the link can read the locations.

## Architecture

- `src/graph.rs` builds a directed, mode-aware graph, identifies its largest strongly connected component per mode and runs Dijkstra from each required origin. Locations snap to a connected node within 450 m. A snapped point may be on the wrong side of a barrier or far from the actual entrance.
- `src/tour.rs` uses dynamic programming to find the minimum-cost intermediate stop order for the directed cost matrix. The ten-stop limit bounds exponential work.
- `src/search.rs` builds a prefix index over names and addresses with basic US street abbreviation normalization. Search is limited to mapped entries. It does not interpolate house numbers.
- `src/main.rs` provides the loopback HTTP adapter and serves the local Canvas client in `web/`. The planner is shared with iOS through `src/bridge.rs`.
- `ios/` contains the initial SwiftUI planner and MapLibre Native map. The iOS build has not been verified on macOS. Its scope is search, mode selection, stop editing and route previews. Simulation, sharing and reports are currently in the Windows preview.

## iOS development

On a Mac with Xcode, Rust via rustup, Python 3 and XcodeGen, run `sh ios/prepare.sh` from the repository root. Open `ios/Pilo.xcodeproj`, allow Swift Package Manager to fetch [MapLibre Native](https://github.com/maplibre/maplibre-gl-native-distribution), then select an iPhone simulator matching your Mac's architecture. The script builds both the simulator and device static libraries and generates a local map style. Rerun after changes to Rust, the pack or the project specification. Device signing and a production bundle ID still need configuration.

## Map data

[Data provenance and rebuild instructions](data/README.md) cover the included Atlanta pack. Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the [Open Database License 1.0](https://opendatacommons.org/licenses/odbl/1-0/). The pack is derived from the [Geofabrik Georgia extract](https://download.geofabrik.de/north-america/us/georgia.html).

## Checks

```sh
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test --locked
cargo build --locked --lib --no-default-features
```

With the preview running and Python Playwright plus Chromium installed, run `python tests/browser.py`. The test blocks outbound requests. It uses a temporary browser context and writes a sample route link to its clipboard.

## Next milestones

- Validate snapping, one-way exceptions, turn restrictions and turn costs against known Georgia trips. Add map matching and rerouting before real navigation.
- Split Georgia into downloadable regions with cross-boundary routing, versioned manifests, checked updates and rollback. Add opt-in GPS and controls for automatic downloads.
- Add optional sign-in, a Rust synchronization service for expiring reports and live traffic, and portable route sharing. Keep planning independent of that service.
- Add voice commands and test distraction, accessibility and offline behavior on devices.

The repository is private. An open-source license for the application code has not been selected. Before publication, check rights to the app icon and choose a code license. The bundled [DM Sans](web/DM-Sans-LICENSE.txt) font and [Lucide](web/Lucide-LICENSE.txt) icons retain their own licenses.
