#!/bin/bash
set -euo pipefail

mode=${1:---periodic}
context=${2:-huahuo-monitor-test}
case "$mode" in
    --deploy) ;;
    --periodic) export KUBECONFIG=${KUBECONFIG:-/etc/huahuo-monitor/kubeconfig} ;;
    *) echo 'Usage: reconcile-proxy-whitelist.sh [--deploy|--periodic] [KUBECONFIG_CONTEXT]' >&2; exit 2 ;;
esac

kubectl_test=(kubectl --context "$context" --request-timeout=12s -n ns-monitoring)
if [[ -n ${GRAFANA_PROXY_CACHE_DIR:-} ]]; then
    kubectl_test+=(--cache-dir "$GRAFANA_PROXY_CACHE_DIR")
fi

for attempt in 1 2 3; do
    endpoints=$("${kubectl_test[@]}" get --raw /api/v1/namespaces/ns-monitoring/endpoints/grafana-auth)
    gateway_ip=$(jq -r '
        [.subsets[]?.addresses[]?
          | select(.targetRef.kind == "Pod" and ((.targetRef.name // "") | startswith("grafana-auth-")))
          | .ip]
        | unique
        | if length == 1 and (.[0] | test("^172\\.16\\.[0-9]{1,3}\\.[0-9]{1,3}$")) then .[0] else empty end
    ' <<< "$endpoints")
    if [[ -z $gateway_ip ]]; then
        [[ $mode == --periodic ]] && exit 0
        echo 'Expected one ready Grafana Auth gateway Pod in the test ACK subnet.' >&2
        exit 1
    fi

    deployment=$("${kubectl_test[@]}" get deployment grafana -o json)
    if ! jq -e 'any(.spec.template.spec.containers[] | select(.name == "grafana") | .env[]?;
                   .name == "GF_AUTH_PROXY_ENABLED" and .value == "true")' <<< "$deployment" >/dev/null; then
        [[ $mode == --periodic ]] && exit 0
        echo 'Grafana auth proxy must be enabled before syncing the whitelist.' >&2
        exit 1
    fi
    patch=$(jq -c --arg ip "$gateway_ip" --arg mode "$mode" '
        select($mode == "--deploy" or (.metadata.generation == .status.observedGeneration
            and .spec.replicas == .status.availableReplicas))
        | .metadata.resourceVersion as $version
        | .spec.template.spec.containers | to_entries[] | select(.value.name == "grafana")
        | .value.env as $env
        | ($env | map(.name) | index("GF_AUTH_PROXY_WHITELIST")) as $index
        | "/spec/template/spec/containers/\(.key)/env" as $path
        | [{op:"test", path:"/metadata/resourceVersion", value:$version}] as $guard
        | if $index == null then
            $guard + [{op:"add", path:($path + "/-"), value:{name:"GF_AUTH_PROXY_WHITELIST", value:$ip}}]
          elif $env[$index].value == $ip then empty
          else
            $guard + [{op:"replace", path:($path + "/" + ($index | tostring)),
                       value:{name:"GF_AUTH_PROXY_WHITELIST", value:$ip}}]
          end
    ' <<< "$deployment")
    [[ -n $patch ]] || exit 0

    if "${kubectl_test[@]}" patch deployment grafana --type=json --patch "$patch" -o name; then
        printf 'Updated Grafana auth proxy whitelist to %s.\n' "$gateway_ip"
        exit 0
    fi
    [[ $mode == --deploy && $attempt != 3 ]] || exit 1
    sleep 1
done
