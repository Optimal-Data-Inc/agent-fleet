# Contributing to Fleet

Thanks for looking. Fleet is built by [Optimal Data Inc.](https://optimaldata.org) and used every day, so
small, focused changes that keep it working are the easiest to accept.

## Run it without touching your real Fleet

```
cd dashboard && npm ci
mkdir /tmp/fleet-dev && echo '{"port":7899,"key":"dev"}' > /tmp/fleet-dev/config.json
FLEET_DIR=/tmp/fleet-dev node server/index.ts      # the server, on its own data folder
npm run dev                                        # the page, with hot reload
```

Open `http://127.0.0.1:7899/?key=dev`. It lists the agents running on your machine.

## Before a pull request

```
python3 fleet selftest          # the CLI
cd dashboard
npm run typecheck && npm test   # the server and the page
```

`app/build.sh test` runs the Swift app's tests (needs Xcode and `brew install xcodegen`).

## What helps most

- **A status that was read wrong.** Save the screen
  (`tmux capture-pane -p -t =NAME: > dashboard/test/fixtures/<tool>/<state>-<label>.txt`), remove anything
  private from it, and fix the pattern in `dashboard/server/detect.ts`. The fixture is the test.
- **Linux.** The CLI works there; the dashboard is only tested on macOS.
- **Bugs with steps to repeat them.**

## Style

- Keep changes small and say what you tested.
- No new dependencies for a few lines of code. The CLI stays one file on the standard library.
- Plain words in anything a user reads.
- Never commit anything from `~/.fleet/`, keys, or screens with private content.
