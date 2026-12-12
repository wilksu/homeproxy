#!/bin/bash
# Refresh only binary snapshots; runtime domain updates belong to sing-box.
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "$0")/.."; pwd)"
exec python3 "$ROOT_DIR/scripts/rule-seeds.py" update "$@"
