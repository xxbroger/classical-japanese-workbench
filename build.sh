#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

APP_NAME="Classical Japanese Workbench"
EXEC_NAME="ClassicalJapaneseWorkbench"
APP_BUNDLE="$SCRIPT_DIR/${APP_NAME}.app"
CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"

# CJW_ARCHS chooses the processor types: "arm64" (default, Apple silicon) or "arm64 x86_64" for a
# universal app (GitHub's build uses that, so it can run on Intel build machines too)
ARCHS="${CJW_ARCHS:-arm64}"
echo "==> Compiling native macOS executable ($EXEC_NAME) for: $ARCHS..."
BUILD_TMP="$(mktemp -d)"
trap 'rm -rf "$BUILD_TMP"' EXIT

# Build for macOS 13 and later (without -target, swiftc targets the macOS version of the
# Mac doing the build, and the app then refuses to open on any older macOS)
SLICES=()
for ARCH in $ARCHS; do
  swiftc \
    -target "$ARCH-apple-macos13.0" \
    -O \
    -swift-version 5 \
    -lz \
    -framework AppKit \
    -framework WebKit \
    -framework PDFKit \
    -framework Security \
    -framework ImageIO \
    -framework JavaScriptCore \
    -framework UniformTypeIdentifiers \
    Sources/ClassicalJapaneseWorkbench/*.swift \
    -o "$BUILD_TMP/$EXEC_NAME-$ARCH"
  SLICES+=("$BUILD_TMP/$EXEC_NAME-$ARCH")
done
if [[ ${#SLICES[@]} -eq 1 ]]; then
  mv "${SLICES[0]}" "$BUILD_TMP/$EXEC_NAME"
else
  lipo -create "${SLICES[@]}" -output "$BUILD_TMP/$EXEC_NAME"
fi

echo "==> Generating native multi-resolution AppIcon.icns..."
"$BUILD_TMP/$EXEC_NAME" --generate-icns "$SCRIPT_DIR/Resources/AppIcon.icns"

echo "==> Assembling '${APP_NAME}.app' bundle in clean local temp directory..."
STAGED_APP="$BUILD_TMP/${APP_NAME}.app"
STAGED_CONTENTS="$STAGED_APP/Contents"
STAGED_MACOS="$STAGED_CONTENTS/MacOS"
STAGED_RESOURCES="$STAGED_CONTENTS/Resources"

mkdir -p "$STAGED_MACOS" "$STAGED_RESOURCES"
cp "$BUILD_TMP/$EXEC_NAME" "$STAGED_MACOS/$EXEC_NAME"
chmod 755 "$STAGED_MACOS/$EXEC_NAME"
cp "$SCRIPT_DIR/Resources/Info.plist" "$STAGED_CONTENTS/Info.plist"
cp "$SCRIPT_DIR/Resources/AppIcon.icns" "$STAGED_RESOURCES/AppIcon.icns"
cp -R "$SCRIPT_DIR/Resources/WebUI" "$STAGED_RESOURCES/WebUI"

# Strip any cloud/provenance extended attributes before signing
xattr -cr "$STAGED_APP" 2>/dev/null || true

# Ad-hoc sign in clean local storage
codesign --force --deep --sign - "$STAGED_APP"

rm -rf "$APP_BUNDLE"
ditto --norsrc --noextattr "$STAGED_APP" "$APP_BUNDLE"
xattr -cr "$APP_BUNDLE" 2>/dev/null || true
codesign --force --deep --sign - "$APP_BUNDLE"

echo "==> Built successfully: $APP_BUNDLE"
