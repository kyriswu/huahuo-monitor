#!/bin/bash
set -euo pipefail
assets=${MONITOR_WRITE_ASSETS:-/etc/huahuo-monitor/private-write}
source "$assets/bindings.env"
"$assets/render-original.sh" "$@" | python3 "$assets/render.py" central \
    --dashboard "$assets/kubernetes-status.json" \
    --image-repository "${MONITOR_IMAGE_REPOSITORY:?}" --client-cn "${MONITOR_CLIENT_CN:?}"
