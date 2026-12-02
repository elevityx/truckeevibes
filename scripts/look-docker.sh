#!/bin/sh
# Look baselines in the pinned Playwright image (amd64, same as CI). Usage: sh scripts/look-docker.sh [--update-snapshots]
set -eu
IMAGE='mcr.microsoft.com/playwright:v1.64.1-noble@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f'
exec docker run --rm --platform linux/amd64 --ipc=host -v "$PWD":/work -v tv-look-node-modules:/work/node_modules -w /work "$IMAGE" \
  bash -euc 'apt-get update -qq && apt-get install -y -qq xz-utils
    N=v22.12.0; F=node-$N-linux-x64.tar.xz; cd /tmp
    curl -fsSLO "https://nodejs.org/dist/$N/$F"
    curl -fsSL "https://nodejs.org/dist/$N/SHASUMS256.txt" | grep " $F\$" | sha256sum -c -
    tar -xJf "$F" -C /opt; export PATH="/opt/node-$N-linux-x64/bin:$PATH"; node --version | grep -qx "$N"
    cd /work && npm ci && npm run build:fixture && npx playwright test -c playwright.look.config.ts "$@"' bash "$@"