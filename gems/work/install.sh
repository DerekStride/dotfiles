#!/usr/bin/env bash
set -e

if ! command -v cargo >/dev/null 2>&1; then
    echo "Rust/Cargo not found, skipping work build"
    exit 0
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
echo "Building work..."
cargo build --locked --release --manifest-path "$SCRIPT_DIR/Cargo.toml"
