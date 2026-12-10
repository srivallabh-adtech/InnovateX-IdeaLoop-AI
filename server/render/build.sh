#!/usr/bin/env bash
# Render build command (Root Directory: server):   bash render/build.sh
# Installs the server's packages and Litestream (pinned version, checked against its SHA-256).
set -euo pipefail
cd "$(dirname "$0")/.."
pip install -r requirements.txt -r render/requirements.txt

LS_VERSION=0.5.20
LS_SHA256=4e1688865b0b3e064de9ca3c6b4145389c4835b05c416e584f034b9c3bf424f6   # litestream-0.5.20-linux-x86_64.tar.gz
mkdir -p render/bin
if [ ! -x render/bin/litestream ] || ! render/bin/litestream version 2>/dev/null | grep -q "$LS_VERSION"; then
  tmp=$(mktemp -d)
  curl -fsSL -o "$tmp/ls.tar.gz" \
    "https://github.com/benbjohnson/litestream/releases/download/v${LS_VERSION}/litestream-${LS_VERSION}-linux-x86_64.tar.gz"
  echo "$LS_SHA256  $tmp/ls.tar.gz" | sha256sum -c -
  tar -xzf "$tmp/ls.tar.gz" -C "$tmp"
  install -m 755 "$(find "$tmp" -type f -name litestream | head -1)" render/bin/litestream
  rm -rf "$tmp"
fi
render/bin/litestream version
