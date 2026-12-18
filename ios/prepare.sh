#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p ios/Generated/simulator ios/Generated/device
python3 tools/ios_config.py
python3 tools/native_style.py
case "$(uname -m)" in
    arm64) simulator=aarch64-apple-ios-sim ;;
    x86_64) simulator=x86_64-apple-ios ;;
    *) echo 'Unsupported Mac architecture'; exit 1 ;;
esac
rustup target add "$simulator" aarch64-apple-ios
for target in "$simulator" aarch64-apple-ios; do
    cargo build --locked --lib --release --no-default-features --target "$target"
done
cp "target/$simulator/release/libpilo.a" ios/Generated/simulator/
cp target/aarch64-apple-ios/release/libpilo.a ios/Generated/device/
cd ios
xcodegen generate
