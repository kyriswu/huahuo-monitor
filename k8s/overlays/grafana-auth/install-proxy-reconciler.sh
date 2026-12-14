#!/bin/bash
set -euo pipefail

source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
deploy_script=$source_dir/../../deploy-test-from-ecs.sh
unit=huahuo-monitor-grafana-proxy

if [[ $EUID != 0 || $(hostname) != iZ2zeaydxol26pp3dxg1akZ ]]; then
    echo 'Install the Grafana proxy reconciler as root on test ACK Node01.' >&2
    exit 1
fi

id huahuo-monitor >/dev/null
runuser -u huahuo-monitor -- test -r /etc/huahuo-monitor/kubeconfig
bash -n "$source_dir/reconcile-proxy-whitelist.sh"
bash -n "$deploy_script"
install -o root -g root -m 0755 "$source_dir/reconcile-proxy-whitelist.sh" /etc/huahuo-monitor/reconcile-grafana-proxy.sh
install -o root -g root -m 0644 "$source_dir/systemd/$unit.service" "$source_dir/systemd/$unit.timer" /etc/systemd/system/
systemd-analyze verify "/etc/systemd/system/$unit.service" "/etc/systemd/system/$unit.timer"
systemctl daemon-reload
systemctl start "$unit.service"
systemctl enable --now "$unit.timer"
systemctl is-active "$unit.timer"

staged_deploy=$(mktemp /etc/huahuo-monitor/deploy-test.sh.XXXXXX)
trap 'rm -f -- "$staged_deploy"' EXIT
install -o root -g huahuo-monitor -m 0750 "$deploy_script" "$staged_deploy"
mv -f -- "$staged_deploy" /etc/huahuo-monitor/deploy-test.sh
