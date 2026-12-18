#!/usr/bin/env bash
# =============================================================================
# Classical Japanese Workbench — publish a test build from this Mac
#
#   bash test-release.sh                      release notes = the commits since the last Mac release
#   bash test-release.sh "What changed"       your own release notes
#   bash test-release.sh --dry-run            do everything except publish
#
# It builds the last commit (not uncommitted edits) in a temporary copy, so this folder and the app in
# it aren't touched. Then it signs the update with your release key and publishes it as a GitHub
# pre-release. Copies with "Receive Test Builds" turned on are offered it; the file is stored on
# GitHub, so this Mac can be off after that. To pass it on to everyone, run "Release to everyone"
# (.github/workflows/release-to-everyone.yml).
#
# This is the small "core" build: the app without the bundled Python and OCR models. When it is
# installed, the updater copies those over from the installed app (see UpdateManager.swift). If
# package.sh's Python packages or models changed, use release.sh instead.
#
# The version is the newest published Mac version plus one, e.g. 1.2.0 → 1.2.1.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="Classical Japanese Workbench"
EXEC_NAME="ClassicalJapaneseWorkbench"
KEY_FILE="$HOME/.classical-japanese-workbench/release-signing-key"
PB=/usr/libexec/PlistBuddy

die() { printf '\n!! %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

DRY_RUN=0
NOTES=""
for ARG in "$@"; do
  case "$ARG" in
    --dry-run) DRY_RUN=1 ;;
    --*) die "Unknown option: $ARG" ;;
    *) [[ -z "$NOTES" ]] || die "Put the release notes in quotes"; NOTES="$ARG" ;;
  esac
done

# -----------------------------------------------------------------------------
step "[1/4] Checking"
[[ -f "$KEY_FILE" ]] || die "The release signing key is missing: $KEY_FILE"
command -v gh >/dev/null 2>&1 || die "The GitHub tool is missing (brew install gh, then: gh auth login)"

if [[ -n "$(git status --porcelain)" ]]; then
  [[ $DRY_RUN -eq 1 ]] || die "There are uncommitted changes. Commit them first, so the test build matches the code on GitHub."
  echo "    Note: uncommitted changes are not in this build."
fi
git fetch --quiet origin main
if [[ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]]; then
  [[ $DRY_RUN -eq 1 ]] || die "This folder and GitHub's main branch differ. Push or pull first."
  echo "    Note: this folder and GitHub's main branch differ."
fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
SRC="$TMP/src"
mkdir "$SRC"
git archive HEAD | tar -x -C "$SRC"
PLIST="$SRC/Resources/Info.plist"
REPO="$($PB -c 'Print :CJWUpdateRepo' "$PLIST")"
RUNTIME="$($PB -c 'Print :CJWRuntimeVersion' "$PLIST")"
BASE="$($PB -c 'Print :CFBundleShortVersionString' "$PLIST")"

# Windows releases (windows-v…) and the permanent links (…-latest) share the repo: only v<number> counts
RELEASES="$(gh release list --repo "$REPO" --limit 200 --json tagName,publishedAt \
  --jq '.[] | select(.tagName | test("^v[0-9]+(\\.[0-9]+)+$")) | "\(.tagName[1:]) \(.publishedAt)"')" \
  || die "Can't read the releases in $REPO (is gh signed in? gh auth login)"
LATEST_LINE="$(printf '%s\n' "$RELEASES" | sort -V | tail -1)"
LATEST="${LATEST_LINE%% *}"
LATEST_DATE="${LATEST_LINE#* }"
NEWEST="$(printf '%s\n%s\n' "$BASE" "$LATEST" | sort -V | tail -1)"
IFS=. read -r MAJOR MINOR PATCH <<< "$NEWEST"
PATCH=$(( ${PATCH:-0} + 1 ))
VERSION="$MAJOR.$MINOR.$PATCH"
echo "    Newest published: ${LATEST:-none}. This one will be $VERSION, from commit $(git rev-parse --short HEAD)."

if [[ -z "$NOTES" ]]; then
  NOTES="$(git log --no-merges --format='- %s' ${LATEST_DATE:+--since="$LATEST_DATE"} | grep -v '\[skip ci\]' || true)"
  [[ -n "$NOTES" ]] || NOTES="$(git log -1 --format='- %s')"
fi
NOTES="Test build

$NOTES"

# -----------------------------------------------------------------------------
step "[2/4] Building $VERSION (Apple silicon and Intel)"
$PB -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
$PB -c "Set :CFBundleVersion $PATCH" "$PLIST"
CJW_ARCHS="arm64 x86_64" bash "$SRC/build.sh" > "$TMP/build.log" 2>&1 || { cat "$TMP/build.log" >&2; die "The build failed. Nothing was published."; }
APP="$SRC/$APP_NAME.app"
BIN="$APP/Contents/MacOS/$EXEC_NAME"
mkdir -p "$APP/Contents/Resources/metom"
cp "$SRC/metom/metom_worker.py" "$SRC/metom/parseq_crop_worker.py" "$APP/Contents/Resources/metom/"
xattr -cr "$APP"
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --strict "$APP"
ARCHS_BUILT=" $(lipo -archs "$BIN") "
[[ "$ARCHS_BUILT" == *" arm64 "* && "$ARCHS_BUILT" == *" x86_64 "* ]] || die "The app wasn't built for both processor types (got:$ARCHS_BUILT)"
"$BIN" --self-test || die "The app's self-test failed. Nothing was published."

# -----------------------------------------------------------------------------
step "[3/4] Zipping and signing the update"
[[ "$("$BIN" --release-pubkey "$KEY_FILE")" == "$($PB -c 'Print :CJWUpdatePublicKey' "$PLIST")" ]] \
  || die "The signing key doesn't match CJWUpdatePublicKey in Info.plist. Installed copies would reject this update."
ZIP="$TMP/Classical-Japanese-Workbench-$VERSION-mac-core-r$RUNTIME.zip"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
"$BIN" --release-sign "$KEY_FILE" "$ZIP" > "$ZIP.sig"
[[ -s "$ZIP.sig" ]] || die "Signing failed"
echo "    $(du -h "$ZIP" | cut -f1 | tr -d ' ')  $(basename "$ZIP")"

# -----------------------------------------------------------------------------
if [[ $DRY_RUN -eq 1 ]]; then
  step "[4/4] Dry run: nothing was published"
  mkdir -p "$SCRIPT_DIR/dist/dry-run"
  cp "$ZIP" "$ZIP.sig" "$SCRIPT_DIR/dist/dry-run/"
  printf '    The files are in dist/dry-run/. The release notes would be:\n\n%s\n' "$NOTES"
  exit 0
fi

step "[4/4] Publishing to GitHub ($REPO)"
gh release create "v$VERSION" "$ZIP" "$ZIP.sig" \
  --repo "$REPO" \
  --prerelease \
  --title "$APP_NAME $VERSION (test build)" \
  --notes "$NOTES"
printf '\n==> Test build %s is published. Copies with "Receive Test Builds" turned on can install it with Check for Updates…\n' "$VERSION"
