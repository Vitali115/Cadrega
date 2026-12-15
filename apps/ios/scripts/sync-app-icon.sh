#!/bin/sh
# The iPhone uses the glyph and glass layers from the Icon Composer document of Cadrega for Mac
# (apps/desktop/resources/mac/AppIcon.icon), compiled by Xcode for iOS with its light, dark,
# tinted and clear appearances. The launch screen uses the glyph silhouette on a transparent ground.
#
#     sh apps/ios/scripts/sync-app-icon.sh
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
source="$repo/apps/desktop/resources/mac/AppIcon.icon"
[ -d "$source" ] || { echo "missing $source" >&2; exit 1; }

rm -rf "$here/Resources/AppIcon.icon"
cp -R "$source" "$here/Resources/AppIcon.icon"

# Match the installed Dock icon's #101010 ground in both iOS appearances.
python3 - "$here/Resources/AppIcon.icon/icon.json" <<'PYTHON'
import json
import sys
from pathlib import Path

path = Path(sys.argv[1])
icon = json.loads(path.read_text())
near_black = {"solid": "srgb:0.06275,0.06275,0.06275,1.00000"}
icon["fill-specializations"] = [
    {"value": near_black},
    {"appearance": "dark", "value": near_black},
]
path.write_text(json.dumps(icon, indent=2) + "\n")
PYTHON

launch="$here/Resources/Assets.xcassets/LaunchIcon.imageset"
mkdir -p "$launch"
# Render the solid base paths at each native pixel size. A centered 752-unit
# viewBox on the 1024-unit artboard gives the mark an 80 pt width on a 100 pt canvas.
python3 - "$here/Resources/AppIcon.icon/Assets/Glyph.svg" "$launch" <<'PYTHON'
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

svg = "http://www.w3.org/2000/svg"
ET.register_namespace("", svg)
source = ET.parse(sys.argv[1])
# The white base paths define the logo. The remaining layers paint the metallic finish.
paths = source.findall(f"./{{{svg}}}g/{{{svg}}}path[@fill='white']")
if not paths:
    raise ValueError("Glyph.svg has no solid base paths")
root = ET.Element(f"{{{svg}}}svg", viewBox="136 136 752 752")
for path in paths:
    ET.SubElement(root, f"{{{svg}}}path", d=path.attrib["d"])
glyph = ET.ElementTree(root)
with tempfile.TemporaryDirectory() as temp:
    vector = Path(temp) / "Launch.svg"
    for suffix, ink in [("", "#111111"), ("-Dark", "#ffffff")]:
        root.set("fill", ink)
        for scale in (2, 3):
            pixels = str(100 * scale)
            root.set("width", pixels)
            root.set("height", pixels)
            glyph.write(vector, encoding="utf-8")
            output = Path(sys.argv[2]) / f"LaunchIcon{suffix}@{scale}x.png"
            subprocess.run(["sips", "-s", "format", "png", vector, "--out", output],
                           check=True, stdout=subprocess.DEVNULL)
PYTHON
echo "synced AppIcon.icon and LaunchIcon from $source"
