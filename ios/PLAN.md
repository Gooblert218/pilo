# Pilo iOS integration plan

Work runs from highest risk to simplest change. Hosting is deferred. The native target and the Rust API are the two deliverables.

1. **Account security and the Rust API.** Reject forged or expired identities, replayed challenges and client-supplied user IDs. Store password hashes and opaque session digests. Bound request size, authentication attempts and concurrent expensive work. Exercise sign-out and account deletion across multiple sessions.
2. **Native onboarding and session lifecycle.** Offer guest use, password registration and Google sign-in. Bind identity to the configured server. Keep the session in the device Keychain. Verify offline launch, relaunch, revocation, cancellation and server changes.
3. **GPS and camera.** Use heading at walking speed, course while driving, and keep map exploration independent from navigation. Check stationary rotation, poor fixes, recenter, rerouting and stopping on a phone.
4. **Nearby search.** Rank local packs, history, address matches and online places together. Use current position with permission and the map center otherwise. Check multiple branches, aliases, explicit city searches and offline fallback.
5. **Appearance.** Start in light mode, preserve an explicit night choice and ignore automatic changes to device appearance.
6. **Integration verification.** Exercise Rust and API tests, build the iOS target and run native tests on a Mac. Test Google callbacks and sensors on an iPhone before a pilot. Keep desktop evidence separate from device validation.


## Verification record

The Rust release build, 19 Rust tests, Clippy, the server-free library build and the Python suites for accounts, nationwide search, addresses and iOS configuration passed on Windows. A live API check near ZIP 30041 returned multiple distance-ordered RaceTrac and Burger King branches. The Swift parser and project configuration checks passed.

The Xcode build, PiloTests run, physical sensor tests and full OAuth callback remain open. The iOS setup guide lists the required environment and device checks. A successful browser test cannot establish native GPS or Keychain behavior.
