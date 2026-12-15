#!/usr/bin/env bash
# Run with the iPhone unlocked, trusted, connected by USB and in Developer Mode.
set -euo pipefail
ios_dir="$(cd "$(dirname "$0")/.." && pwd)"
target_name="${1:?Pass the USB iPhone name or UDID}"
build_dir="$(mktemp -d "${TMPDIR:-/tmp}/cadrega-deploy.XXXXXXXX")"
trap 'rm -rf "$build_dir"' EXIT
ready_device() {
  xcrun devicectl list devices --json-output "$build_dir/devices.json" >/dev/null || return 1
  python3 - "$build_dir/devices.json" "$1" <<'PY'
import json
import sys
with open(sys.argv[1]) as source:
    devices = json.load(source)["result"]["devices"]
matches = [d for d in devices if d.get("hardwareProperties", {}).get("reality") == "physical"
           and sys.argv[2] in (d["hardwareProperties"].get("udid"), d.get("deviceProperties", {}).get("name"))]
if len(matches) != 1:
    sys.exit("Connect one matching iPhone, or pass its UDID as the script argument.")
device = matches[0]
if device["connectionProperties"].get("transportType") != "wired":
    sys.exit("Connect and unlock the iPhone via USB, then trust this Mac.")
props = device["deviceProperties"]
if props.get("developerModeStatus") != "enabled" or device["connectionProperties"].get("pairingState") != "paired":
    sys.exit("Enable Developer Mode, unlock the iPhone, and pair it with this Mac.")
print(device["hardwareProperties"]["udid"])
PY
}
udid="$(ready_device "$target_name")"
xcrun devicectl device info lockState --device "$udid" >/dev/null || true
"$ios_dir/scripts/build-rust-xcframework.sh"
xcodebuild -project "$ios_dir/Cadrega.xcodeproj" -scheme Cadrega -configuration Debug \
  -sdk iphoneos -destination "id=$udid" -derivedDataPath "$build_dir/build" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
app="$build_dir/build/Build/Products/Debug-iphoneos/Cadrega.app"
codesign --verify --strict "$app"
ready_device "$udid" >/dev/null
xcrun devicectl device install app --device "$udid" "$app"
bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"
xcrun devicectl device process launch --device "$udid" "$bundle_id"
