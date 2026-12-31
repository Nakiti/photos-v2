#!/bin/sh
# Draws Focal's PLACEHOLDER app icon (white focus brackets around a ring) for iOS
# and Android. Needs ImageMagick (`brew install imagemagick`).
# Replace the generated files with the real artwork before a store release; see
# docs/release.md. The Android 8+ icon is drawable/ic_launcher_foreground.xml.
set -e
cd "$(dirname "$0")/.."
IOS=ios/frontend/Images.xcassets/AppIcon.appiconset/AppIcon.png
RES=android/app/src/main/res

# Square, opaque, no alpha channel: Apple rejects icons with transparency.
magick -size 1024x1024 xc:'#111111' -fill none -stroke white -strokewidth 56 \
  -draw 'stroke-linecap round stroke-linejoin round path "M 232,392 L 232,232 L 392,232"' \
  -draw 'stroke-linecap round stroke-linejoin round path "M 632,232 L 792,232 L 792,392"' \
  -draw 'stroke-linecap round stroke-linejoin round path "M 792,632 L 792,792 L 632,792"' \
  -draw 'stroke-linecap round stroke-linejoin round path "M 392,792 L 232,792 L 232,632"' \
  -draw 'circle 512,512 512,380' \
  -alpha off -strip "PNG24:$IOS"

for entry in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  size=${entry#*:}
  dir="$RES/mipmap-${entry%%:*}"
  magick "$IOS" \( -size 1024x1024 xc:black -fill white -draw 'roundrectangle 0,0 1023,1023 180,180' \) \
    -alpha off -compose CopyOpacity -composite -resize "${size}x${size}" -strip "PNG32:$dir/ic_launcher.png"
  magick "$IOS" -resize 80% -background '#111111' -gravity center -extent 1024x1024 \
    \( -size 1024x1024 xc:black -fill white -draw 'circle 512,512 512,0' \) \
    -alpha off -compose CopyOpacity -composite -resize "${size}x${size}" -strip "PNG32:$dir/ic_launcher_round.png"
done
