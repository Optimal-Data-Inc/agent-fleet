#!/bin/sh
# The iPhone app in the simulator with live data, no hands needed: ./sim.sh [agent] [tab] [page] (tab: ideas|opti|team|more; page: checklists|docs|history|memory|settings). Then: xcrun simctl io booted screenshot out.png
# xcodebuild can't name a simulator on this Mac (CoreSimulator mismatch), so it builds for "any simulator" and simctl installs it.
# No -sdk here: it would force the iPhone SDK onto the Watch app too, and that build fails.
cd "$(dirname "$0")" && xcodegen generate >/dev/null || exit 1
B="$HOME/Library/Caches/fleet-app-build"
xcodebuild -derivedDataPath "$B" -skipPackagePluginValidation -scheme Fleet-iOS -destination 'generic/platform=iOS Simulator' \
  ARCHS=arm64 ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO build 2>&1 | grep -E "error:|\*\* " | grep -v "out of date"
xcrun simctl list devices | grep -q Booted || xcrun simctl boot "iPhone 17" 2>/dev/null
xcrun simctl install booted "$B/Build/Products/Debug-iphonesimulator/Fleet.app" 2>&1 | grep -v Install
xcrun simctl terminate booted org.optimaldata.fleet 2>/dev/null
HOST=$(tailscale status --json | python3 -c "import json,sys;print(json.load(sys.stdin)['Self']['DNSName'].rstrip('.'))")
KEY=$(python3 -c "import json;print(json.load(open('$HOME/.fleet/config.json'))['key'])")
SIMCTL_CHILD_FLEET_LINK="https://$HOST/?key=$KEY" SIMCTL_CHILD_FLEET_SELECT="$1" SIMCTL_CHILD_FLEET_TAB="$2" SIMCTL_CHILD_FLEET_PAGE="$3" xcrun simctl launch booted org.optimaldata.fleet 2>&1 | grep -v Install
