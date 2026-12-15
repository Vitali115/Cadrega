#!/bin/bash
set -euo pipefail
ios="$(cd "$(dirname "$0")/.." && pwd)"
crate="$(cd "$ios/../../crates/connect-ios" && pwd)"
case "${1:---release}" in
  --release) profile=release; flags=(--release);;
  --debug) profile=debug; flags=();;
  *) echo "usage: $0 [--debug | --release]" >&2; exit 2;;
esac
export IPHONEOS_DEPLOYMENT_TARGET=26.0
cd "$crate"
target_dir="${CARGO_TARGET_DIR:-$crate/target}"
mkdir -p "$target_dir" "$ios/Frameworks"
target_dir="$(cd "$target_dir" && pwd)"
cargo build --locked --target-dir "$target_dir" ${flags[@]+"${flags[@]}"} --target aarch64-apple-ios --target aarch64-apple-ios-sim
temp="$(mktemp -d "$target_dir/xcframework.XXXXXXXX")"
trap 'rm -rf "$temp"' EXIT
output="CadregaConnectFFI.xcframework"
xcodebuild -create-xcframework \
  -library "$target_dir/aarch64-apple-ios/$profile/libcadrega_connect_ios.a" -headers "$crate/include" \
  -library "$target_dir/aarch64-apple-ios-sim/$profile/libcadrega_connect_ios.a" -headers "$crate/include" \
  -output "$temp/$output"
rm -rf "$ios/Frameworks/$output"
mv "$temp/$output" "$ios/Frameworks/$output"
