# Grafana 统一登录测试配置

本目录在测试监控清单上追加独立的 `grafana-auth` 网关。HTTPS 入口代理到监控命名空间的 `grafana-auth:8080`。网络策略允许同命名空间的网关 Pod 访问 Grafana TCP 3000。Grafana 和网关的 HTTP 探针仍由各自所在节点执行。 [Kubernetes NetworkPolicy](https://kubernetes.io/docs/concepts/services-networking/network-policies/)

回调查询参数携带一次性票据。为入口访问日志配置仅记录请求路径，省略回调查询字符串。

使用支持 `/v1/access` 的 huahuo-auth 版本。在它的私有客户端配置 `clients` 下登记 `huahuo-monitor@test`，将同一个客户端密钥保存到 `ns-monitoring/grafana-auth-client` Secret 的 `client-secret` 键。若鉴权服务在集群外，`rolesUrl` 使用它可访问的 Grafana HTTPS 入口加 `/auth/roles`。

```json
{
  "huahuo-monitor@test": {
    "name": "花火监控 Grafana",
    "callback": "https://grafana.example.com/auth/callback",
    "token": "<客户端密钥>",
    "rolesUrl": "http://grafana-auth.example-monitoring.svc.cluster.local:8080/auth/roles"
  }
}
```

在鉴权中心为实际使用者分配 Grafana 角色。Grafana 的退出按钮清除网关会话，鉴权中心的登录会话由鉴权中心管理。

## 测试 ACK 网关 IP 同步

Grafana 依据请求来源 IP 信任鉴权网关。测试发布在网关就绪后调用 `reconcile-proxy-whitelist.sh`。Node01 上的 systemd 定时器用现有 `huahuo-monitor` 部署身份复用同一个脚本，每 45 秒检查是否需要更新白名单。只有一个就绪的网关 IP 且 Grafana 已完成上一轮滚动时，定时器才会更新配置。

在 Node01 首次启用或升级定时器时，从已审核的仓库版本执行以下命令。安装器同时升级固定云助手命令使用的 `deploy-test.sh`。应用入口、镜像和鉴权服务地址继续从 Node01 已有的 `grafana-auth.env` 读取。

```sh
sudo bash k8s/overlays/grafana-auth/install-proxy-reconciler.sh
systemctl show huahuo-monitor-grafana-proxy.timer -p ActiveState -p LastTriggerUSec
```

从仓库根目录设置以下参数并渲染。镜像使用实际仓库名和完整 SHA-256 digest。传入已有测试清单路径时，渲染器直接叠加这份清单。省略路径时，它先渲染 [测试 overlay](../test/README.md)。

```sh
export GRAFANA_AUTH_IMAGE='registry.example.com/huahuo/grafana-auth@sha256:<digest>'
export GRAFANA_PUBLIC_ORIGIN='https://grafana.example.com'
export HUAHUO_AUTH_URL='http://huahuo-auth.example-apps.svc.cluster.local:8080'
export HUAHUO_AUTH_PUBLIC_ORIGIN='https://auth.example.com'
bash k8s/overlays/grafana-auth/render.sh
```
