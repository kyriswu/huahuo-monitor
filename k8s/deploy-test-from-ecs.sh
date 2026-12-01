#!/bin/bash
# Entry point for the fixed Cloud Assistant command on the test deployment ECS.
set -euo pipefail
umask 077

cloud_assistant=false
if [[ ${1:-} == --cloud-assistant ]]; then
    cloud_assistant=true
    shift
fi
if [[ $# != 1 || ! "$1" =~ ^[0-9a-f]{40}$ ]]; then
    if [[ $cloud_assistant == true ]]; then
        printf '%s\n' '{"status":"failed","sha":null}'
    else
        printf '%s\n' 'Usage: bash deploy-test-from-ecs.sh [--cloud-assistant] MAIN_COMMIT_SHA' >&2
    fi
    exit 2
fi

sha=$1
workdir=
exec 3>&1
finish() {
    local result=$?
    trap - EXIT
    if [[ -n $workdir ]]; then
        rm -rf -- "$workdir" || true
    fi
    if (( result == 0 )); then
        printf '{"status":"passed","sha":"%s"}\n' "$sha" >&3
    elif [[ $cloud_assistant == true ]]; then
        printf '{"status":"failed","sha":"%s"}\n' "$sha" >&3
    fi
    exit "$result"
}
trap finish EXIT

if [[ $cloud_assistant == true ]]; then
    # Keep deployment diagnostics out of the Cloud Assistant JSON receipt.
    exec >/dev/null 2>&1
    log_dir=${HUAHUO_MONITOR_DEPLOY_LOG_DIR:-${TMPDIR:-/tmp}}
    log_file=$(mktemp "$log_dir/huahuo-monitor-test.$sha.XXXXXX")
    exec >>"$log_file" 2>&1
fi

: "${HUAHUO_TEST_ACK_CONTEXT:?Set the existing test ACK kubeconfig context}"

kubectl_test=(kubectl --context "$HUAHUO_TEST_ACK_CONTEXT" --request-timeout=30s)
workdir=$(mktemp -d)
git -C "$workdir" init -q
git -C "$workdir" fetch -q --depth=1 https://github.com/kyriswu/huahuo-monitor.git refs/heads/main
[[ "$(git -C "$workdir" rev-parse FETCH_HEAD)" == "$sha" ]] || { echo "main moved; deploy the latest workflow run" >&2; exit 1; }
git -C "$workdir" checkout -q --detach "$sha"

cd "$workdir"
"${kubectl_test[@]}" get namespace ns-monitoring ns-applications -o name >&2
"${kubectl_test[@]}" -n ns-monitoring get secret grafana-admin rds-api -o name >&2
"${kubectl_test[@]}" -n ns-monitoring get configmap rds-slow-logs-settings -o name >&2

# The test namespace, storage, and ClusterRoles are provisioned once by an administrator.
# The deployment account reconciles only namespaced resources.
renderer=${HUAHUO_MONITOR_TEST_RENDERER:-k8s/overlays/test/render.sh}
if [[ $cloud_assistant == true ]]; then
    : "${HUAHUO_MONITOR_TEST_RENDERER:?Set the reviewed test renderer installed on the deployment host}"
fi
deployments=(deployment/prometheus deployment/grafana deployment/loki deployment/alloy
    deployment/kube-state-metrics deployment/rds-slow-logs)
if [[ -n ${GRAFANA_AUTH_IMAGE:-} ]]; then
    auth_renderer=${HUAHUO_MONITOR_GRAFANA_AUTH_RENDERER:-k8s/overlays/grafana-auth/render.sh}
    if [[ $cloud_assistant == true ]]; then
        : "${HUAHUO_MONITOR_GRAFANA_AUTH_RENDERER:?Set the reviewed Grafana auth renderer installed on the deployment host}"
    fi
    bash "$renderer" > rendered-base.yaml
    bash "$auth_renderer" rendered-base.yaml > rendered-all.yaml
    deployments+=(deployment/grafana-auth)
else
    bash "$renderer" > rendered-all.yaml
fi
awk '
    function emit() {
        if (document != "" && kind !~ /^(Namespace|ClusterRole|StorageClass|PersistentVolume)$/) {
            printf "---\n%s", document
        }
    }
    /^---$/ { emit(); document = ""; kind = ""; next }
    /^kind: / { kind = $2 }
    { document = document $0 "\n" }
    END { emit() }
' rendered-all.yaml > rendered.yaml
files=(-f rendered.yaml -f k8s/application-access.yaml)
# Server's existing ingress policy already isolates these four roles.
policy=$("${kubectl_test[@]}" -n ns-applications get networkpolicy huahuo-server-ingress --ignore-not-found -o json)
if [[ -n "$policy" ]]; then
    if jq -e '.spec.podSelector == {
        matchLabels: {"app.kubernetes.io/name": "huahuo-server"},
        matchExpressions: [
            {key: "app.kubernetes.io/component", operator: "In", values: ["api", "worker", "scheduler", "admin"]}
        ]
    } and ((.spec.policyTypes | index("Ingress")) != null)' <<< "$policy" >/dev/null; then
        files+=(-f k8s/server-metrics-policy.yaml)
    else
        echo "Server ingress selector changed; review the optional cross-namespace metrics policy" >&2
    fi
fi

"${kubectl_test[@]}" apply --server-side --dry-run=server --field-manager=huahuo-monitor "${files[@]}" >&2
if [[ -n ${GRAFANA_AUTH_IMAGE:-} ]]; then
    # Restrict access before Grafana starts accepting proxy identity headers.
    "${kubectl_test[@]}" apply --server-side --field-manager=huahuo-monitor \
        -f k8s/overlays/grafana-auth/network-policy.yaml >&2
fi
"${kubectl_test[@]}" apply --server-side --field-manager=huahuo-monitor "${files[@]}" >&2
if [[ -n ${GRAFANA_AUTH_IMAGE:-} ]]; then
    "${kubectl_test[@]}" -n ns-monitoring rollout status deployment/grafana-auth --timeout=6m >&2
    trusted_ips=$("${kubectl_test[@]}" -n ns-monitoring get endpoints grafana-auth -o json |
        jq -er '[.subsets[]?.addresses[]?.ip] | unique | select(length > 0) | join(",")')
    "${kubectl_test[@]}" -n ns-monitoring set env deployment/grafana "GF_AUTH_PROXY_WHITELIST=$trusted_ips" >&2
fi
kubectl --context "$HUAHUO_TEST_ACK_CONTEXT" -n ns-monitoring rollout status --timeout=6m "${deployments[@]}" >&2
