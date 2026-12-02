#!/bin/bash
set -euo pipefail
exec /usr/bin/python3 /etc/huahuo-auth-notify/sender.py "$0"
# HUAHUO_NOTIFICATION_PAYLOAD
{{payload}}
