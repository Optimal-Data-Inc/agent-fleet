#!/bin/sh
# Picture of the Mac app's own window with live data: ./snap.sh out.png [agent] [seconds]. Needs ./build.sh mac first.
pkill -x Fleet; sleep 0.5
FLEET_SNAPSHOT="$1" FLEET_SELECT="$2" FLEET_SNAPSHOT_WAIT="${3:-6}" "$HOME/Library/Caches/fleet-app-build/Build/Products/Debug/Fleet.app/Contents/MacOS/Fleet" >/dev/null 2>&1
echo "exit $?"
