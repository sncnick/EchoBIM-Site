#!/bin/sh
set -eu
cd "$(dirname "$0")"
export PATH="/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$PATH"
mkdir -p tiles empty
if ! command -v docker >/dev/null 2>&1; then
  echo "Install Docker Desktop and start it, then open this file again."
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Waiting for Docker Desktop..."
  if [ "$(uname -s)" = Darwin ]; then open -a Docker; fi
  tries=0
  until docker info >/dev/null 2>&1; do
    tries=$((tries+1))
    if [ "$tries" -gt 60 ]; then echo "Docker did not start. Open Docker Desktop and try again."; exit 1; fi
    sleep 2
  done
fi
if [ -f echobim-site-arm64.tar.gz ] && [ "$(uname -m)" = arm64 ]; then
  if [ -f SHA256SUMS ]; then shasum -a 256 -c SHA256SUMS; fi
  docker image load -i echobim-site-arm64.tar.gz
  docker compose up -d --no-build --wait
else
  node start.cjs --install-only
  docker compose up -d --build --wait
fi
address="http://$(docker compose port site 4318)"
echo "Open $address"
if [ "$(uname -s)" = Darwin ]; then open "$address"; fi
