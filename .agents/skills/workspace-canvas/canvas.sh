#!/usr/bin/env bash
set -eu
app=$(cd -P -- "$(dirname -- "$0")/" && cd ../../.. && pwd -P)
cd "$app"
# Keep wrapper diagnostics off the JSON/UUID output stream.
exec bash tools/run-with-node.sh bash -c 'exec node prototypes/canvas/canvas.mjs "$@" >&3 3>&-' canvas "$@" 3>&1 1>&2
