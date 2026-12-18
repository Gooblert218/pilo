# Pilo on iPhone

Use the [integration plan](PLAN.md) to track the native app and API work. The phone QR launcher opens a browser build. Native code requires an iOS build on a Mac.

## Local development

1. From the repository root, run `cargo run --locked --release`. Keep the API on loopback during local testing. By default the iOS simulator connects to `http://127.0.0.1:4317` on its Mac.
2. With Xcode, Rust via rustup, Python 3 and XcodeGen installed, run `sh ios/prepare.sh`. Open `ios/Pilo.xcodeproj` and run the Pilo scheme. Use Product → Test to run PiloTests. Sign the app for your team to use an iPhone.
3. A physical iPhone needs a reachable HTTPS API origin for accounts, nationwide tiles and routing. For an unconfigured build, use Saved trips → Pilo server. For a fixed build set `PILO_SERVER_URL` before preparing the project. A fixed build ignores previous manual server preferences. The URL must have no credentials, query, fragment or path.
4. Choose guest access or create a username and password. The location prompt follows a separate choice. The app opens in light mode. Night is an explicit preference under Saved trips.

No deployment is included. Without a server, the phone can use its five packs and request US place matches directly from Photon. Network search does not download nationwide routing or maps by itself.

## Enable Google sign-in

Create two public OAuth client IDs in one Google Cloud project, following [Google’s iOS setup](https://developers.google.com/identity/sign-in/ios/start-integrating). The iOS client must match the signed bundle identifier (currently `app.pilo.navigation`). The Web application client identifies the Rust API as the ID token audience. A Web client ID here is an OAuth identifier for the backend. Add testers to the Google consent configuration as needed.

Set the following environment on the build Mac, substituting your values. Rerun the prepare script after changes.

```sh
export PILO_SERVER_URL=https://api.example.org
export PILO_GOOGLE_IOS_CLIENT_ID=REPLACE-ios.apps.googleusercontent.com
export PILO_GOOGLE_CLIENT_ID=REPLACE-server.apps.googleusercontent.com
sh ios/prepare.sh
```

On the Rust server set the **same** `PILO_GOOGLE_CLIENT_ID` and set `PILO_SECURE_COOKIES=1` behind HTTPS. Restart the process. No client secret belongs in the app or repository. Google sign-in stays hidden without build configuration. The server rejects Google login without its configured audience.

## Security and data boundaries

- Pilo sends account requests only to the chosen origin, with redirects disabled. The app stores the Pilo session in a device-only Keychain entry scoped to the API URL. A temporary Google ID token is exchanged for a Pilo session. The SDK signs out locally following that exchange.
- The server validates RS256 signatures using cached Google public keys, issuer, audience, expiry and subject, and atomically consumes a single-use five-minute challenge. Google identities use a separate namespace derived from the verified subject. They are never merged with password accounts by email.
- Passwords use Argon2. Session identifiers come from OS randomness. SQLite stores only the digest, with a 30-day expiry. Sign-out clears local credentials and tries to revoke the current server session. Offline sign-out leaves that server session valid until expiry. Account deletion requires connectivity and removes account records, corrections and all sessions. Unattributed road reports expire separately. Saved trips stay on the device until cleared.
- The community API caps bodies at 16 KiB and limits parallel work. Each process allows 20 account attempts and 60 report mutations per minute per TCP peer. A proxy may aggregate clients into one peer. Apply per-client controls at a trusted proxy before a public deployment. Avoid logging requests, coordinates, credentials or session cookies. Keep the SQLite directory private.
- Online place suggestions send text and coordinates rounded to 0.01 degrees. Numbered suggestions use the local Pilo index. Submitted address searches may also reach Photon and Census. Disable automatic requests under Saved trips → Online search suggestions. GPS distances are computed on-device.
- Before public release, test credential recovery, abuse controls, moderation, backup restoration, Google revocation and App Store login compliance. The current app is for private testing. Foreground location is required.

## Verification

On Windows or macOS run `cargo test --locked --release`, `cargo build --locked --release`, then the Python scripts in `tests` named `community.py`, `national.py`, `addresses.py` and `ios_config.py`.

On an iPhone, check denied and approximate location, walking and compass rotation while stationary, losing GPS, panning and recentering. Test sign-in cancellation, force quitting and reopening, signing out, account deletion across devices, then searching for the same brand before and after moving the map. Check the map-center fallback with location disabled. Use passenger testing for driving guidance.
