#!/bin/sh
# Build or test quietly: ./build.sh mac|ios|test. Prints only errors and the result line.
cd "$(dirname "$0")" && xcodegen generate >/dev/null || exit 1
case "$1" in
  ios) set -- -scheme Fleet-iOS -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build ;;
  test) set -- -scheme Fleet-Mac -destination 'platform=macOS' CODE_SIGN_IDENTITY=- test ;;
  *) set -- -scheme Fleet-Mac -destination 'platform=macOS' CODE_SIGN_IDENTITY=- build ;;
esac
# built outside ~/Desktop: macOS asks permission before an app reads files there, which hangs the tests
xcodebuild -derivedDataPath "$HOME/Library/Caches/fleet-app-build" -skipPackagePluginValidation "$@" 2>&1 |
  grep -E "^/.*(error|warning: var|warning: unused)|error:|\*\* |Test run|✘|recorded an issue" | grep -vE "CoreSimulator|\[Connection\]|◇" | cut -c1-400 | sort -u | head -40
