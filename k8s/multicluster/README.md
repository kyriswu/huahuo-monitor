# 跨环境指标采集

正式集群使用 Prometheus Agent 采集 kubelet 资源指标、工作负载副本和应用指标。共享 Prometheus 通过双向 TLS 接收写入。Grafana 的 `kubernetes-status` 看板可以按 `test` 和 `prod` 查看节点、Pod 和服务副本。

## 渲染

使用 Python 3 和 PyYAML。部署端提供绑定值，CI 使用本地示例值。镜像仓库需提供模板列出的 ARM64 镜像摘要。

```sh
python3 k8s/multicluster/render.py central \
  --dashboard grafana/kubernetes/kubernetes-status.json \
  --client-cn "$MONITOR_CLIENT_CN" --image-repository "$MONITOR_IMAGE_REPOSITORY" \
  < base.yaml > central.yaml

python3 k8s/multicluster/render.py production \
  --application-config k8s/prometheus.yml --receiver "$MONITOR_RECEIVER_URL" \
  --namespace "$MONITOR_NAMESPACE" --pull-secret "$MONITOR_PULL_SECRET" \
  --image-repository "$MONITOR_IMAGE_REPOSITORY" > collector.yaml

python3 k8s/multicluster/render.py test-permissions > central-node-rbac.yaml
```

接收端保留原 Prometheus 查询 Service，单独校验写入方证书及其 CN。接收端与采集端的证书 Secret 均使用 `tls.crt`、`tls.key` 和 `ca.crt`。证书轮换后验证 `up{env="prod"}` 的时间戳持续更新。

固定发布入口可使用 `central-wrapper.sh`。安装时将原渲染器保存为 `render-original.sh`，在同目录由运维提供只允许管理员修改的 `bindings.env`，包含 `MONITOR_CLIENT_CN` 和 `MONITOR_IMAGE_REPOSITORY`。随后沿用现有 Grafana 登录网关的渲染流程。主机转发单元使用 `.in` 模板，在部署端填入私网监听地址、允许的来源 CIDR、接收 Service 地址以及它的单主机 CIDR，并执行 `systemd-analyze verify`。实际网络绑定和证书由各环境单独保管。

共享 Prometheus 的现有 PVC 保存已接收的数据。采集器用 emptyDir 暂存待发送样本，整个 Pod 重建时尚未送达的样本可能丢失。
