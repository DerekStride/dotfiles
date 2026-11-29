#!/usr/bin/env bash
set -euo pipefail

# Bootstrap Lazy.nvim and install the configured plugins.
nvim --headless '+Lazy! sync' +qa
