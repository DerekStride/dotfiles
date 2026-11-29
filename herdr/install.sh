#!/usr/bin/env bash

set -e

if ! command -v herdr >/dev/null 2>&1
then
  exit 0
fi

topic_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
herdr plugin link "$topic_dir/runtime/managed-agents" >/dev/null
