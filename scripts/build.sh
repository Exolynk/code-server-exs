#!/usr/bin/env bash
# Runs the grammar tests and packages dist/exs-language-<version>.vsix.
# With EXS_CORPUS=<dir>, also compares the highlighting of all .exs files in
# <dir> with the ExS compiler (builds tools/reference first).
set -euo pipefail
cd "$(dirname "$0")/.."

[ -d node_modules ] || npm ci --no-audit --no-fund

if [ -n "${EXS_CORPUS:-}" ]; then
  cargo build --release --quiet --manifest-path tools/reference/Cargo.toml
  mapfile -t files < <(find "$EXS_CORPUS" -name '*.exs' -not -path '*/node_modules/*')
  node test/run.mjs "${files[@]}"
else
  node test/run.mjs
fi

mkdir -p dist
npx vsce package --allow-missing-repository --out dist/
