#!/bin/sh
# Set CADREGA_REPO to owner/repository to install from a fork or mirror instead of Vitali115/Cadrega.
set -eu
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) target=darwin-arm64 ;;
  Linux-x86_64) target=linux-x64 ;;
  Linux-aarch64|Linux-arm64) target=linux-arm64 ;;
  *) echo "Unsupported platform" >&2; exit 1 ;;
esac
repo=${CADREGA_REPO:-Vitali115/Cadrega}
base="https://github.com/$repo/releases/latest/download"
archive=cadrega-core-$target.tar.gz
prefix=$HOME/.local
lib=$prefix/lib/cadrega-core
mkdir -p "$lib" "$prefix/bin"
stage=$(mktemp -d "$lib/.install.XXXXXXXX")
trap 'rm -rf "$stage"' 0
trap 'exit 1' HUP INT TERM
cd "$stage"
curl -fsSL "$base/$archive" -o "$archive"
curl -fsSL "$base/SHA256SUMS" -o SHA256SUMS
expected=$(awk -v file="$archive" '$2 == file { print $1 }' SHA256SUMS)
if command -v sha256sum >/dev/null 2>&1; then
  sum=$(sha256sum "$archive")
else
  sum=$(shasum -a 256 "$archive")
fi
[ "${sum%% *}" = "$expected" ] || { echo "Checksum mismatch for $archive" >&2; exit 1; }
tar -xzf "$archive"
./cadrega-core/bin/cadrega-core --help >/dev/null
# Immutable installation; replace the regular launcher with a same-filesystem rename.
release=$(mktemp -d "$lib/release.XXXXXXXX")
mv cadrega-core "$release/"
cat > launcher <<END
#!/bin/sh
exec "\$HOME/.local/lib/cadrega-core/${release##*/}/cadrega-core/bin/cadrega-core" "\$@"
END
chmod 755 launcher
mv -f launcher "$prefix/bin/cadrega-core"
