"""Provision the Kubernetes workload status dashboard."""
def build_kubernetes_dashboard(save, panel, table, field, semantic, variable, loki):
    scrape = 'up{job="kube-state-metrics",env="$env"}'
    labels = 'job="kube-state-metrics",env="$env",namespace=~"$namespace"'
    scope = f'{{{labels}}}'
    pod_key = 'on (env,namespace,pod,uid)'
    active_phase = f'kube_pod_status_phase{{{labels},phase=~"Pending|Running|Unknown"}} == 1'
    waiting_phase = f'kube_pod_status_phase{{{labels},phase=~"Pending|Unknown"}} == 1'
    running_phase = f'kube_pod_status_phase{{{labels},phase="Running"}} == 1'
    ready_pods = f'kube_pod_status_ready{{{labels},condition="true"}} == 1'
    running_unready = f'({running_phase}) unless {pod_key} ({ready_pods})'
    bad_pods = f'({waiting_phase}) or {pod_key} ({running_unready})'
    restarts = f'increase(kube_pod_container_status_restarts_total{scope}[$__range])'
    replica_gaps = []
    expected, available_counts = [], []
    for kind, name, desired, available in (
        ('Deployment', 'deployment', 'kube_deployment_spec_replicas', 'kube_deployment_status_replicas_available'),
        ('StatefulSet', 'statefulset', 'kube_statefulset_replicas', 'kube_statefulset_status_replicas_ready'),
        ('DaemonSet', 'daemonset', 'kube_daemonset_status_desired_number_scheduled', 'kube_daemonset_status_number_available'),
    ):
        for metric, series in ((desired, expected), (available, available_counts)):
            item = f'label_replace({metric}{scope}, "workload", "$1", "{name}", "(.+)")'
            series.append(f'max by (env,namespace,workload) ({item})')
        gap = f'({desired}{scope} - {available}{scope}) > 0'
        named = f'label_replace({gap}, "workload", "$1", "{name}", "(.+)")'
        replica_gaps.append(f'label_replace({named}, "kind", "{kind}", "workload", "(.+)")')
    gaps = ' or '.join(replica_gaps)
    zero_when_scraped = f' or on () (0 * ({scrape} == 1))'
    panels = [
        semantic(panel(1, '状态采集', 'stat', (0, 0, 6, 4), scrape),
                 [(None, 'red'), (1, 'green')]),
        semantic(panel(2, '未就绪 Pod', 'stat', (6, 0, 6, 4), f'count({bad_pods})' + zero_when_scraped,
                       description='统计当前待调度、状态未知或运行中尚未就绪的 Pod。历史驱逐记录可在 Kubernetes 告警事件中查看。'),
                 [(None, 'green'), (1, 'red')]),
        semantic(panel(3, '副本不足的工作负载', 'stat', (12, 0, 6, 4), f'count({gaps})' + zero_when_scraped),
                 [(None, 'green'), (1, 'red')]),
        panel(4, '容器重启 · 所选时段', 'stat', (18, 0, 6, 4), f'sum({restarts})' + zero_when_scraped,
              description='Prometheus 根据所选时间范围内的采样估算重启次数。'),
        table(5, '当前 Pod 状态', (0, 4, 12, 10),
              f'({active_phase}) * {pod_key} group_left(node) kube_pod_info{scope}',
              {'namespace': '命名空间', 'pod': 'Pod', 'node': '节点', 'phase': '阶段'}, sort='pod', descending=False),
        table(6, '副本不足的工作负载', (12, 4, 12, 10), gaps,
              {'namespace': '命名空间', 'kind': '类型', 'workload': '工作负载', 'Value': '缺少副本'}),
        table(7, '容器等待原因', (0, 14, 12, 8), f'kube_pod_container_status_waiting_reason{scope} == 1',
              {'namespace': '命名空间', 'pod': 'Pod', 'container': '容器', 'reason': '原因'}, sort='pod', descending=False),
        table(8, '容器重启 · 所选时段', (12, 14, 12, 8), restarts + ' > 0',
              {'namespace': '命名空间', 'pod': 'Pod', 'container': '容器', 'Value': '次数'}),
        table(9, '运行中未就绪的 Pod', (0, 22, 24, 8),
              running_unready,
              {'namespace': '命名空间', 'pod': 'Pod'}, sort='pod', descending=False),
        {'id': 10, 'title': 'Kubernetes 告警事件', 'type': 'logs', 'datasource': loki,
         'gridPos': {'x': 0, 'y': 30, 'w': 24, 'h': 12},
         'targets': [{'refId': 'A', 'datasource': loki, 'queryType': 'range', 'editorMode': 'code',
                      'expr': '{job="kubernetes-events",namespace=~"$namespace"} | label_format source_env=`{{ if .env }}{{ .env }}{{ else }}test{{ end }}` | source_env="$env" | logfmt | type="Warning"'}],
         'options': {'showTime': True, 'wrapLogMessage': True, 'enableLogDetails': True}},
    ]
    field(panels[0], 'Value', {'mappings': [{'type': 'value', 'options': {
        '0': {'text': '异常'}, '1': {'text': '正常'},
    }}]})
    # Keep resource use and replica counts visible before the diagnostic tables.
    for item in panels[4:]:
        item['gridPos']['y'] += 23
    resource = 'job="kubelet-resource",env="$env"'
    pods = resource + ',namespace=~"$namespace"'
    panels.extend([
        panel(11, '节点 CPU 使用量', 'timeseries', (0, 4, 12, 7),
              f'rate(node_cpu_usage_seconds_total{{{resource}}}[5m])', 'cores',
              '最近五分钟平均使用的 CPU 核数。', '{{node}}'),
        panel(12, '节点内存工作集', 'timeseries', (12, 4, 12, 7),
              f'node_memory_working_set_bytes{{{resource}}}', 'bytes', legend='{{node}}'),
        panel(13, 'Pod CPU 使用量', 'timeseries', (0, 11, 12, 7),
              f'rate(pod_cpu_usage_seconds_total{{{pods}}}[5m])', 'cores', legend='{{pod}}'),
        panel(14, 'Pod 内存工作集', 'timeseries', (12, 11, 12, 7),
              f'pod_memory_working_set_bytes{{{pods}}}', 'bytes', legend='{{pod}}'),
    ])
    workloads = table(15, '服务副本状态', (0, 18, 24, 9), ' or '.join(expected),
                      {'namespace': '命名空间', 'workload': '工作负载', 'Value #A': '期望副本',
                       'Value #B': '可用副本'}, sort='workload', descending=False)
    workloads['targets'].append({**workloads['targets'][0], 'refId': 'B', 'expr': ' or '.join(available_counts)})
    workloads['transformations'].insert(0, {'id': 'merge', 'options': {}})
    panels.append(workloads)
    panels.sort(key=lambda item: (item['gridPos']['y'], item['gridPos']['x']))
    env = variable('env', '环境', 'label_values(up{job="kube-state-metrics"}, env)', 'test')
    env.update(multi=False, includeAll=False, current={'selected': True, 'text': 'test', 'value': 'test'})
    env.pop('allValue', None)
    namespace = variable('namespace', '命名空间', 'label_values(kube_pod_info{job="kube-state-metrics",env="$env"}, namespace)', 'ns-applications')
    save('kubernetes-status', 'Kubernetes 工作负载', panels, 'kubernetes', [env, namespace],
         '按环境查看节点与 Pod 的 CPU、内存、服务副本和容器重启。')
