#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH"
if ! command -v docker >/dev/null 2>&1; then
  echo "Install Docker with Compose v2, then run this launcher again." >&2
  exit 1
fi
if [ "$(uname -s)" = Darwin ] && ! docker info >/dev/null 2>&1; then
  open -a Docker
  tries=0
  until docker info >/dev/null 2>&1; do
    tries=$((tries+1))
    if [ "$tries" -gt 60 ]; then echo "Docker did not start." >&2; exit 1; fi
    sleep 2
  done
fi
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum -c SHA256SUMS
else
  shasum -a 256 -c SHA256SUMS
fi
mkdir -p tiles empty
docker image load -i echobim-site.tar.gz
docker compose up -d --no-build --pull never --wait
endpoint=$(docker compose port site 4318)
echo "Open http://$endpoint/"
if [ "$(uname -s)" = Darwin ] && [ "${NO_BROWSER:-0}" != 1 ]; then
  open "http://$endpoint/"
fi
