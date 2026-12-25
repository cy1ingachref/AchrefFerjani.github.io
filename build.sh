#!/bin/sh
# Check, test and build everything into dist/. Needs blood 0.0.23, clang and wasm-ld.
set -eu
cd "$(dirname "$0")"
blood check
blood test engine site
mkdir -p dist
blood build engine.root --emit cdylib --target wasm32-unknown-unknown -o dist/engine.wasm
blood run site.main -- dist/index.html
cp -r web/. dist/
chmod -R a+rX dist
ls -l dist
