#!/usr/bin/env bash
# Fetches userplugins that live in other repos into src/userplugins.
# Run before `pnpm build`. Safe to re-run; it replaces the previous copy.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/src/userplugins"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# name | repo | path inside repo | branch
PLUGINS=(
  "WaveDuck|https://github.com/SanderNF/wave-duck.git|vencord/WaveDuck|master"
)

mkdir -p "$DEST"

for entry in "${PLUGINS[@]}"; do
  IFS='|' read -r name repo path branch <<< "$entry"
  echo "==> $name"
  checkout="$TMP/$name"
  git clone -q --depth 1 --filter=blob:none --sparse --branch "$branch" "$repo" "$checkout"
  git -C "$checkout" sparse-checkout set "$path"
  rm -rf "$DEST/$name"
  cp -R "$checkout/$path" "$DEST/$name"
  rm -rf "$DEST/$name/.git"
done

echo "Userplugins fetched into $DEST"
