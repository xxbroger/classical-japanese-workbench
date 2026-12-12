#!/usr/bin/env bash
# =============================================================================
# Classical Japanese Workbench — publish a new version (Mac) to GitHub Releases
#
#   bash release.sh 1.1.0 "Short description of what changed"
#   bash release.sh 1.1.0 --notes-file CHANGES.md
#
# What it does:
#   1. sets the app's version number (Resources/Info.plist)
#   2. builds the shareable app and disk image (package.sh)
#   3. zips the app and signs the zip with your private release key
#   4. publishes a GitHub release with three files:
#        Classical-Japanese-Workbench-<version>.dmg          for new users
#        Classical-Japanese-Workbench-<version>-mac.zip      what the app downloads to update itself
#        Classical-Japanese-Workbench-<version>-mac.zip.sig  its signature (the app refuses anything unsigned)
#      and copies the disk image to the "mac-latest" release, the permanent link on the front page
#
# Copies of the app that have the updater check the release repo when they start and offer
# "Update and Restart". The repo is set in Resources/Info.plist (CJWUpdateRepo).
#
# The private signing key lives in ~/.classical-japanese-workbench/release-signing-key and is created
# on the first run. BACK IT UP and never share it: without it you cannot publish updates that existing
# copies will accept (colleagues would have to reinstall by hand once).
#
# This "full" release includes Python and the OCR models (~300 MB). Everyday changes don't need it:
# pushing to the source repo makes a small test build automatically (.github/workflows/test-build.yml),
# and "Release to everyone" on GitHub passes a tested build on to colleagues. Use this script for the
# first release, and whenever package.sh's Python packages or models change — then also raise
# CJWRuntimeVersion in Resources/Info.plist by one, and use a new minor version (1.1.x → 1.2.0).
#
# Publishing needs the GitHub command-line tool (brew install gh; gh auth login). Without it the script
# stops after making the files and tells you how to upload them in the browser.
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="Classical Japanese Workbench"
EXEC_NAME="ClassicalJapaneseWorkbench"
PLIST="$SCRIPT_DIR/Resources/Info.plist"
KEY_DIR="$HOME/.classical-japanese-workbench"
KEY_FILE="$KEY_DIR/release-signing-key"
PB=/usr/libexec/PlistBuddy

die() { printf '\n!! %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

VERSION="${1:-}"
[[ "$VERSION" =~ ^[0-9]+(\.[0-9]+){1,2}$ ]] || die "Usage: bash release.sh <version like 1.1.0> \"what changed\"   (or --notes-file FILE)"
shift
NOTES=""
if [[ "${1:-}" == "--notes-file" ]]; then
  [[ -f "${2:-}" ]] || die "Notes file not found: ${2:-}"
  NOTES="$(cat "$2")"
else
  NOTES="${1:-}"
fi
[[ -n "$NOTES" ]] || NOTES="Classical Japanese Workbench $VERSION"

REPO="$($PB -c 'Print :CJWUpdateRepo' "$PLIST" 2>/dev/null || true)"
[[ "$REPO" == */* ]] || die "Set CJWUpdateRepo in Resources/Info.plist (e.g. xxbroger/classical-japanese-workbench-releases)"

CURRENT="$($PB -c 'Print :CFBundleShortVersionString' "$PLIST")"
newer() { [[ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" == "$1" && "$1" != "$2" ]]; }
newer "$VERSION" "$CURRENT" || [[ "$VERSION" == "$CURRENT" ]] || die "Version $VERSION is older than the current $CURRENT"

# Must also be newer than every release already published (test builds included)
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1 && gh repo view "$REPO" >/dev/null 2>&1; then
  LATEST_TAG="$(gh release list --repo "$REPO" --limit 100 --json tagName --jq '.[].tagName' 2>/dev/null | grep -E '^v[0-9]' | sed 's/^v//' | sort -V | tail -1)"
  if [[ -n "$LATEST_TAG" ]] && ! newer "$VERSION" "$LATEST_TAG"; then
    die "Version $LATEST_TAG is already published. Use a higher number (e.g. the next minor version)."
  fi
fi

# Number of the bundled Python + models, which small test builds check (see UpdateManager.swift)
$PB -c 'Print :CJWRuntimeVersion' "$PLIST" >/dev/null 2>&1 || $PB -c 'Add :CJWRuntimeVersion string 1' "$PLIST"

# -----------------------------------------------------------------------------
step "[1/5] Release signing key"
if [[ ! -f "$KEY_FILE" ]]; then
  echo "    No signing key yet — creating one (first release)."
  ./build.sh >/dev/null
  PUBKEY="$("$SCRIPT_DIR/$APP_NAME.app/Contents/MacOS/$EXEC_NAME" --release-keygen "$KEY_FILE")"
  chmod 700 "$KEY_DIR"
  echo
  echo "    ********************************************************************"
  echo "    A private release key was created at:"
  echo "      $KEY_FILE"
  echo "    Back it up somewhere safe (e.g. a password manager) and never share it."
  echo "    ********************************************************************"
else
  [[ -x "$SCRIPT_DIR/$APP_NAME.app/Contents/MacOS/$EXEC_NAME" ]] || ./build.sh >/dev/null
  PUBKEY="$("$SCRIPT_DIR/$APP_NAME.app/Contents/MacOS/$EXEC_NAME" --release-pubkey "$KEY_FILE" 2>/dev/null)" || {
    ./build.sh >/dev/null
    PUBKEY="$("$SCRIPT_DIR/$APP_NAME.app/Contents/MacOS/$EXEC_NAME" --release-pubkey "$KEY_FILE")"
  }
fi
PLIST_KEY="$($PB -c 'Print :CJWUpdatePublicKey' "$PLIST" 2>/dev/null || true)"
if [[ -z "$PLIST_KEY" ]]; then
  $PB -c "Set :CJWUpdatePublicKey $PUBKEY" "$PLIST" 2>/dev/null || $PB -c "Add :CJWUpdatePublicKey string $PUBKEY" "$PLIST"
  echo "    Public key added to Resources/Info.plist"
elif [[ "$PLIST_KEY" != "$PUBKEY" ]]; then
  die "The public key in Info.plist doesn't match your signing key. Copies already shared would reject this release. (Restore the original key file, or clear CJWUpdatePublicKey only if no copies with the updater exist yet.)"
fi

# -----------------------------------------------------------------------------
step "[2/5] Setting version $VERSION"
BUILD_NUM="$($PB -c 'Print :CFBundleVersion' "$PLIST" 2>/dev/null || echo 0)"
[[ "$BUILD_NUM" =~ ^[0-9]+$ ]] || BUILD_NUM=0
$PB -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
$PB -c "Set :CFBundleVersion $((BUILD_NUM + 1))" "$PLIST"

# -----------------------------------------------------------------------------
step "[3/5] Building the shareable app (package.sh)"
bash "$SCRIPT_DIR/package.sh"

DIST="$SCRIPT_DIR/dist"
APP="$DIST/$APP_NAME.app"
DMG="$DIST/Classical-Japanese-Workbench-$VERSION.dmg"
ZIP="$DIST/Classical-Japanese-Workbench-$VERSION-mac.zip"
SIG="$ZIP.sig"
[[ -d "$APP" && -f "$DMG" ]] || die "package.sh did not produce the app and disk image"
BUILT_VERSION="$($PB -c 'Print :CFBundleShortVersionString' "$APP/Contents/Info.plist")"
[[ "$BUILT_VERSION" == "$VERSION" ]] || die "Built app reports version $BUILT_VERSION, expected $VERSION"

# -----------------------------------------------------------------------------
step "[4/5] Zipping and signing the update"
rm -f "$ZIP" "$SIG"
ditto -c -k --sequesterRsrc --keepParent "$APP" "$ZIP"
"$APP/Contents/MacOS/$EXEC_NAME" --release-sign "$KEY_FILE" "$ZIP" > "$SIG"
[[ -s "$SIG" ]] || die "Signing failed"
echo "    $(du -h "$ZIP" | cut -f1)  $(basename "$ZIP")"

# -----------------------------------------------------------------------------
step "[5/5] Publishing to GitHub ($REPO)"
if ! command -v gh >/dev/null 2>&1 || ! gh auth status >/dev/null 2>&1; then
  cat <<EOF

    The files are ready in dist/, but the GitHub tool (gh) is not installed or not signed in.
    Either install it (brew install gh, then: gh auth login) and run this script again,
    or publish by hand:
      1. Open https://github.com/$REPO/releases/new
      2. Tag: v$VERSION   Title: Classical Japanese Workbench $VERSION
      3. Describe what changed, and attach these three files from dist/:
           $(basename "$DMG")
           $(basename "$ZIP")
           $(basename "$SIG")
      4. Click "Publish release".
EOF
  exit 0
fi

if ! gh repo view "$REPO" >/dev/null 2>&1; then
  read -r -p "    The repo $REPO doesn't exist yet. Create it now as a PUBLIC repo for releases? [y/N] " ANSWER
  [[ "$ANSWER" =~ ^[Yy] ]] || die "Create the repo first (public), then run again."
  gh repo create "$REPO" --public --add-readme --description "Downloads and automatic updates for Classical Japanese Workbench" >/dev/null
fi

if gh release view "v$VERSION" --repo "$REPO" >/dev/null 2>&1; then
  die "Release v$VERSION already exists in $REPO. Choose a new version number."
fi

gh release create "v$VERSION" "$DMG" "$ZIP" "$SIG" \
  --repo "$REPO" \
  --title "Classical Japanese Workbench $VERSION" \
  --notes "$NOTES"

printf '\n==> Published: https://github.com/%s/releases/tag/v%s\n' "$REPO" "$VERSION"

# Permanent download link for new Mac users (the front page links to it): a fixed-name copy of this
# disk image in the release tagged "mac-latest". It has no update zip, so the app's updater skips it.
# Test builds released with "Release to everyone" carry no disk image: this link keeps the last full
# release's installer, and the app updates itself after installing.
LINK_TAG=mac-latest
FIXED_DMG="$DIST/Classical-Japanese-Workbench-mac.dmg"
cp "$DMG" "$FIXED_DMG"
LINK_NOTES="Permanent download link for Mac: always the newest installer, currently **$VERSION**.

https://github.com/$REPO/releases/download/$LINK_TAG/Classical-Japanese-Workbench-mac.dmg

After installing, the app updates itself to the newest version. Installation steps: see the [front page](https://github.com/$REPO#installing-on-a-mac)."
if gh release view "$LINK_TAG" --repo "$REPO" >/dev/null 2>&1; then
  gh release edit "$LINK_TAG" --repo "$REPO" --prerelease=false --latest=false \
    --title "Mac — download the newest version" --notes "$LINK_NOTES"
else
  gh release create "$LINK_TAG" --repo "$REPO" --target main --latest=false \
    --title "Mac — download the newest version" --notes "$LINK_NOTES"
fi
gh release upload "$LINK_TAG" "$FIXED_DMG" --repo "$REPO" --clobber
rm -f "$FIXED_DMG"
echo "    Permanent Mac download link: https://github.com/$REPO/releases/download/$LINK_TAG/Classical-Japanese-Workbench-mac.dmg"
echo "    Copies with the updater will offer this version the next time they start (or via Check for Updates…)."

# Keep the source repo's version number in step ([skip ci]: no test build for this commit)
if git remote get-url origin >/dev/null 2>&1; then
  read -r -p "    Commit the new version number and push it to GitHub now? [Y/n] " ANSWER
  if [[ ! "$ANSWER" =~ ^[Nn] ]]; then
    git add Resources/Info.plist
    git commit -m "Release $VERSION [skip ci]" >/dev/null && git push && echo "    Pushed."
  fi
else
  echo "    Remember to commit Resources/Info.plist (new version number)."
fi
