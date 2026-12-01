#!/bin/bash
set -euo pipefail
umask 077

if (( $# > 1 )); then
    echo 'Usage: bash k8s/overlays/grafana-auth/render.sh [test-manifest.yaml]' >&2
    exit 2
fi

: "${GRAFANA_AUTH_IMAGE:?Set the gateway image by registry and SHA-256 digest}"
: "${GRAFANA_PUBLIC_ORIGIN:?Set the Grafana HTTPS origin}"
: "${HUAHUO_AUTH_URL:?Set the broker back-channel origin}"
: "${HUAHUO_AUTH_PUBLIC_ORIGIN:?Set the broker HTTPS origin}"

dns_label='[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?'
https_origin="^https://${dns_label}(\\.${dns_label})+(:[0-9]{1,5})?$"
cluster_auth_origin="^http://huahuo-auth\\.${dns_label}\\.svc(\\.cluster\\.local)?:8080$"
if ! [[ $GRAFANA_PUBLIC_ORIGIN =~ $https_origin && $HUAHUO_AUTH_PUBLIC_ORIGIN =~ $https_origin ]]; then
    echo 'Use HTTPS origins with a hostname and no path, query, or trailing slash.' >&2
    exit 2
fi
if ! [[ $HUAHUO_AUTH_URL =~ $https_origin || $HUAHUO_AUTH_URL =~ $cluster_auth_origin ]]; then
    echo 'Use an HTTPS origin or the in-cluster huahuo-auth Service for the broker back channel.' >&2
    exit 2
fi
image_pattern='^[a-z0-9.-]+(:[0-9]{1,5})?/[a-z0-9._-]+(/[a-z0-9._-]+)*@sha256:[0-9a-f]{64}$'
if ! [[ $GRAFANA_AUTH_IMAGE =~ $image_pattern && ${GRAFANA_AUTH_IMAGE%%/*} == *[.:]* ]]; then
    echo 'Use a gateway registry image pinned with @sha256:<digest>.' >&2
    exit 2
fi

repo_root=$(pwd -P)
overlay_dir="$repo_root/k8s/overlays/grafana-auth"
workdir=$(mktemp -d)
trap 'rm -rf -- "$workdir"' EXIT

if (( $# == 1 )); then
    cp -- "$1" "$workdir/monitoring-test.yaml"
else
    bash "$repo_root/k8s/overlays/test/render.sh" > "$workdir/monitoring-test.yaml"
fi
cp "$overlay_dir/kustomization.yaml" "$overlay_dir/gateway.yaml" \
   "$overlay_dir/grafana.patch.yaml" "$overlay_dir/network-policy.yaml" "$workdir/"

public_host=${GRAFANA_PUBLIC_ORIGIN#https://}
printf '%s\n' \
    "GRAFANA_PUBLIC_ORIGIN=$GRAFANA_PUBLIC_ORIGIN" \
    "GRAFANA_DOMAIN=${public_host%%:*}" \
    "GRAFANA_ROOT_URL=$GRAFANA_PUBLIC_ORIGIN/" \
    "HUAHUO_AUTH_URL=$HUAHUO_AUTH_URL" \
    "HUAHUO_AUTH_PUBLIC_ORIGIN=$HUAHUO_AUTH_PUBLIC_ORIGIN" > "$workdir/settings.env"

printf 'images:\n  - name: grafana-auth-image\n    newName: "%s"\n    digest: "%s"\n' \
    "${GRAFANA_AUTH_IMAGE%@*}" "${GRAFANA_AUTH_IMAGE#*@}" >> "$workdir/kustomization.yaml"
kubectl kustomize "$workdir"
