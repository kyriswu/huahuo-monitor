"""Rank completed ingress responses using only sanitized transfer records."""
def build_http_transfer(save, panel, field, loki):
    options = [('Server', 'server'), ('Agent', 'agent'), ('管理后台', 'admin'),
               ('Harness', 'harness'), ('Mac 安装包', 'download')]
    components = {
        'name': 'component', 'type': 'custom', 'label': '流量来源', 'multi': True,
        'query': ','.join(f'{k} : {v}' for k, v in options),
        'options': [{'text': k, 'value': v, 'selected': i < 4} for i, (k, v) in enumerate(options)],
        'includeAll': True, 'allValue': '.*',
        'current': {'text': [k for k, _ in options[:4]], 'value': [v for _, v in options[:4]], 'selected': True},
    }
    source = '{job="huahuo_http_transfer",env="test",component=~"${component:pipe}"}'
    selected = source + ' | json endpoint="endpoint" | __error__=""'
    size = source + ' | json endpoint="endpoint", n="n" | unwrap n | __error__=""'
    total = 'sum(sum_over_time(' + size + '[$__range]))'
    count = 'sum(count_over_time(' + source + '[$__range]))'

    def target(expr, ref='A', legend='', instant=True):
        return {'refId': ref, 'datasource': loki, 'expr': expr, 'legendFormat': legend,
                'queryType': 'instant' if instant else 'range', 'editorMode': 'code'}

    def make(pid, title, kind, pos, expr, unit, description, decimals=2):
        item = panel(pid, title, kind, pos, expr, unit=unit, description=description)
        item['datasource'] = loki
        item['targets'] = [target(expr)]
        item['fieldConfig']['defaults']['decimals'] = decimals
        return item

    notes = ('测试入口完成的 2xx 响应正文，按方法和路由模板汇总。默认排除安装包。'
             '每分钟采集，SSE 结束后计入。图谱代理仅统计一层。未知路径归入 :other。'
             '最多查询最近 72 小时。包含可能的内网调用，不含报文头和 TLS 开销。')
    panels = [
        make(1, '时段响应量', 'stat', (0, 0, 6, 4), total, 'decbytes', notes),
        make(2, '完成请求', 'stat', (6, 0, 6, 4), count, 'locale', '不计 OPTIONS 和非 2xx。', 0),
        make(3, '单次平均', 'stat', (12, 0, 6, 4), total + ' / ' + count, 'decbytes', '响应正文总量除以完成次数。'),
        make(4, '时段估算费用 · 元', 'stat', (18, 0, 6, 4), total + ' * 0.8 / 1000000000',
             'none', '假设全部按公网出网 0.8 元/GB 计费，按十进制换算，仅供优化比较。', 4),
    ]
    measures = [
        ('总流量', 'sum by(endpoint)(sum_over_time(' + size + '[$__range]))', 'decbytes'),
        ('请求次数', 'sum by(endpoint)(count_over_time(' + selected + '[$__range]))', 'locale'),
        ('平均返回', 'avg_over_time(' + size + '[$__range]) by(endpoint)', 'decbytes'),
        ('P95', 'quantile_over_time(0.95,' + size + '[$__range]) by(endpoint)', 'decbytes'),
    ]
    ranking = make(5, '接口流量排行榜 · 点击列名排序', 'table', (0, 4, 24, 15),
                   measures[0][1], 'short', notes + ' P95 为所选时段单次响应正文的第 95 百分位。')
    # All four instant queries must expose the same label set. A separate
    # measure label becomes a join key and splits one endpoint into four rows.
    ranking['targets'] = [target(expr, ref) for ref, (_, expr, _) in zip('ABCD', measures)]
    columns = {'endpoint': '请求方法与接口'}
    columns.update({f'Value #{ref}': name for ref, (name, _, _) in zip('ABCD', measures)})
    ranking['transformations'] = [
        {'id': 'labelsToFields', 'options': {'mode': 'columns'}},
        {'id': 'merge', 'options': {}},
        {'id': 'filterFieldsByName', 'options': {'include': {'names': list(columns)}}},
        {'id': 'organize', 'options': {'renameByName': columns,
                                       'indexByName': {k: i for i, k in enumerate(columns)}}},
    ]
    ranking['options'] = {'showHeader': True, 'cellHeight': 'sm', 'sortBy': [{'displayName': '总流量', 'desc': True}]}
    field(ranking, '请求方法与接口', {'custom.filterable': True, 'custom.wrapText': True})
    for name, _, unit in measures:
        shown = {'unit': unit, 'custom.width': 146, 'decimals': 0 if unit == 'locale' else 2}
        if name == '总流量':
            shown.update({'custom.cellOptions': {'type': 'gauge', 'mode': 'basic'}, 'min': 0,
                          'color': {'mode': 'fixed', 'fixedColor': 'blue'}, 'custom.width': 220})
        field(ranking, name, shown)
    panels.append(ranking)
    trend = 'sum by(component)(sum_over_time(' + source + ' | json n="n" | unwrap n | __error__="" [5m]))'
    chart = make(6, '各来源流量 · 滚动 5 分钟', 'timeseries', (0, 19, 24, 9), trend,
                 'decbytes', '每个采样点统计此前 5 分钟内完成的响应。')
    chart['targets'] = [target(trend, legend='{{component}}', instant=False)]
    chart['interval'] = '1m'
    panels.append(chart)
    save('http-transfer', '接口流量排行榜', panels, 'business', [components], notes)
