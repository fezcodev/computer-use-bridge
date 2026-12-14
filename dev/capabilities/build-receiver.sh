#!/bin/sh
# Run in a disposable directory on the Mac, not in the checkout.
set -eu
app=CUBReceiver.app/Contents
mkdir -p "$app/MacOS"
printf '%s\n' '<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>CUBReceiver</string>
<key>CFBundleIdentifier</key><string>dev.fezco.CUBReceiver</string>
<key>CFBundleName</key><string>CUBReceiver</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>' > "$app/Info.plist"
xcrun swiftc "$(dirname "$0")/Receiver.swift" -o "$app/MacOS/CUBReceiver"
