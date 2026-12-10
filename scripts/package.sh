#!/usr/bin/env bash
set -euo pipefail

# Packages a self-contained macOS tarball (src + production node_modules) for Homebrew.
# Usage: scripts/package.sh <tag> <platform>
# Example: scripts/package.sh v0.1.0 macos-arm64

TAG="${1:?Usage: scripts/package.sh <tag> <platform>}"
PLATFORM="${2:?Usage: scripts/package.sh <tag> <platform>}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST_DIR="$ROOT/dist"
STAGE_DIR="$DIST_DIR/stage-$PLATFORM"
ARCHIVE="$DIST_DIR/niimbot-${TAG}-${PLATFORM}.tar.gz"

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"

cp -R "$ROOT/src" "$STAGE_DIR/src"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/LICENSE" "$ROOT/README.md" "$STAGE_DIR/"

(
  cd "$STAGE_DIR"
  npm ci --omit=dev --ignore-scripts=false
)

# Remove non-macOS native prebuilds so the archive stays lean and passes Homebrew linkage audits.
find "$STAGE_DIR/node_modules" -type d -path "*/prebuilds/*" \
  \( -name "linux-*" -o -name "win32-*" -o -name "android-*" \) \
  -prune -exec rm -rf {} +

# Drop lockfile from final archive
rm -f "$STAGE_DIR/package-lock.json"

# Smoke-test the staged copy
VERSION_OUT="$(node "$STAGE_DIR/src/cli.mjs" --version)"
EXPECTED_VERSION="${TAG#v}"
if [ "$VERSION_OUT" != "$EXPECTED_VERSION" ]; then
  echo "Version mismatch: staged CLI printed '$VERSION_OUT', expected '$EXPECTED_VERSION'" >&2
  exit 1
fi
node "$STAGE_DIR/src/cli.mjs" "Smoke Test" --dry-run > /dev/null

# Package tarball
COPYFILE_DISABLE=1 tar -czf "$ARCHIVE" -C "$STAGE_DIR" src node_modules package.json LICENSE README.md
rm -rf "$STAGE_DIR"

echo "Built $ARCHIVE ($(du -h "$ARCHIVE" | awk '{print $1}'))"
