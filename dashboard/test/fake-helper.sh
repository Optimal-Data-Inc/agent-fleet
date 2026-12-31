#!/bin/bash
# Stand-in for one of Opti's helpers: its screen shows only the lines it is given, as if it had said them.
stty -echo
while IFS= read -r line; do printf '%s\n' "$line"; done
