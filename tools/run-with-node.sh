#!/usr/bin/env bash
# Run a command with the nearest .nvmrc, without changing its working directory.
set -e

nvmrc_dir="$PWD"
while [[ ! -f "$nvmrc_dir/.nvmrc" && "$nvmrc_dir" != / ]]; do
  nvmrc_dir="$(dirname "$nvmrc_dir")"
done

if [[ -f "$nvmrc_dir/.nvmrc" ]]; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    printf 'Cannot load nvm: %s/nvm.sh\n' "$NVM_DIR" >&2
    exit 1
  fi
  . "$NVM_DIR/nvm.sh" --no-use || exit $?
  nvm use || exit $?
fi

exec "$@"
