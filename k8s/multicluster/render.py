"""Render the shared monitoring receiver or the production metrics collector."""
import argparse
import copy
import hashlib
import json
import re
import sys
from pathlib import Path
from string import Template

import yaml

HERE = Path(__file__).resolve().parent
TEST_NS = 'ns-monitoring'
COLLECTOR = 'huahuo-metrics-collector'


def load_file(name):
    return yaml.safe_load((HERE / name).read_text())


def configmap(base, data, namespace):
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()[:12]
    return {'apiVersion': 'v1', 'kind': 'ConfigMap',
            'metadata': {'name': f'{base}-{digest}', 'namespace': namespace}, 'data': data}


def node_job(env, application_namespace):
    job = load_file('kubelet.yml')
    job['metric_relabel_configs'].append({
        'source_labels': ['namespace'], 'regex': f'(|{application_namespace}|{TEST_NS})', 'action': 'keep'})
    job['relabel_configs'].append({'target_label': 'env', 'replacement': env})
    return job


def node_permissions(sa, ns):
    role = load_file('node-role.yml')
    name = role['metadata']['name']
    return [role, {'apiVersion': role['apiVersion'], 'kind': 'ClusterRoleBinding',
                   'metadata': {'name': name}, 'subjects': [{'kind': 'ServiceAccount', 'name': sa, 'namespace': ns}],
                   'roleRef': {'apiGroup': 'rbac.authorization.k8s.io', 'kind': 'ClusterRole', 'name': name}}]


def unique_job(jobs, name):
    found = [job for job in jobs if job['job_name'] == name]
    if len(found) != 1:
        raise ValueError(f'Expected one {name} scrape job')
    return found[0]


def production(application_config, url, namespace, repository, pull_secret):
    from ipaddress import ip_address
    from urllib.parse import urlsplit
    endpoint = urlsplit(url)
    if (endpoint.scheme != 'https' or not ip_address(endpoint.hostname).is_private or
            endpoint.path != '/api/v1/write' or endpoint.query or endpoint.fragment or endpoint.username):
        raise ValueError('Expected an authenticated private HTTPS receiver at /api/v1/write')
    if not re.fullmatch(r'[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?', namespace):
        raise ValueError('Invalid application namespace')
    if not re.fullmatch(r'[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?', pull_secret):
        raise ValueError('Invalid image pull Secret name')
    app = copy.deepcopy(unique_job(yaml.safe_load(Path(application_config).read_text())['scrape_configs'], 'application'))
    for discovery in app['kubernetes_sd_configs']:
        discovery['namespaces'] = {'names': [namespace]}
    for item in app['relabel_configs']:
        if item.get('target_label') == 'env':
            item['replacement'] = 'prod'
    jobs = [node_job('prod', namespace), {'job_name': 'kube-state-metrics',
            'static_configs': [{'targets': ['127.0.0.1:8080'], 'labels': {'env': 'prod'}}]}, app]
    remote = {'url': url, 'tls_config': {'ca_file': '/etc/write-tls/ca.crt',
              'cert_file': '/etc/write-tls/tls.crt', 'key_file': '/etc/write-tls/tls.key'},
              'remote_timeout': '15s', 'queue_config': {'max_shards': 2},
              'write_relabel_configs': [{'target_label': 'env', 'replacement': 'prod'}]}
    config = {'global': {'scrape_interval': '30s', 'scrape_timeout': '8s'},
              'scrape_configs': jobs, 'remote_write': [remote]}
    cm = configmap('huahuo-metrics-scrape', {'prometheus.yml': yaml.safe_dump(config, sort_keys=False)}, namespace)
    manifest = Template((HERE / 'production.yml').read_text()).substitute(
        IMAGE_REPOSITORY=repository, IMAGE_PULL_SECRET=pull_secret, APPLICATION_NAMESPACE=namespace)
    resources = list(yaml.safe_load_all(manifest))
    volumes = resources[-1]['spec']['template']['spec']['volumes']
    next(v for v in volumes if v['name'] == 'config')['configMap']['name'] = cm['metadata']['name']
    return [*node_permissions(COLLECTOR, namespace), cm, *resources]


def named(items, name):
    return next(obj for obj in items if obj['name'] == name)


def update_named(items, item):
    for i, old in enumerate(items):
        if old['name'] == item['name']:
            items[i] = item
            return
    items.append(item)


def central(docs, fallback_dashboard, client_cn, repository):
    if not re.fullmatch(r'[a-zA-Z0-9][-a-zA-Z0-9.]{0,63}', client_cn):
        raise ValueError('Invalid client certificate common name')
    index = {(d['kind'], d['metadata']['name']): d for d in docs if d['metadata'].get('namespace') == TEST_NS}
    prom = index['Deployment', 'prometheus']['spec']['template']['spec']
    config_ref = named(prom['volumes'], 'config')['configMap']
    old = index['ConfigMap', config_ref['name']]
    config = yaml.safe_load(old['data']['prometheus.yml'])
    jobs = config['scrape_configs']
    state = unique_job(jobs, 'kube-state-metrics')
    for entry in state['static_configs']:
        entry.setdefault('labels', {})['env'] = 'test'
    application = unique_job(jobs, 'application')
    application_ns, = application['kubernetes_sd_configs'][0]['namespaces']['names']
    config['scrape_configs'] = [j for j in jobs if j['job_name'] != 'kubelet-resource'] + [node_job('test', application_ns)]
    updated = configmap('prometheus-config', {**old['data'], 'prometheus.yml': yaml.safe_dump(config, sort_keys=False)}, TEST_NS)
    docs[docs.index(old)] = updated
    config_ref['name'] = updated['metadata']['name']
    server = named(prom['containers'], 'prometheus')
    args = server['args']
    args[:] = [a for a in args if not a.startswith('--web.listen-address=') and a != '--web.enable-remote-write-receiver']
    args.extend(['--web.listen-address=127.0.0.1:9091', '--web.enable-remote-write-receiver'])
    nginx = (HERE / 'receiver.conf').read_text().replace('@CLIENT_CN@', client_cn)
    gateway = configmap('metrics-gateway', {'nginx.conf': nginx}, TEST_NS)
    # A full render may already include the receiver's ConfigMap.
    docs[:] = [d for d in docs if not (d['kind']=='ConfigMap' and d['metadata'].get('namespace')==TEST_NS and
                                        d['metadata']['name'].startswith('metrics-gateway-'))]
    docs.append(gateway)
    proxy = Template((HERE / 'proxy-container.yml').read_text()).substitute(IMAGE_REPOSITORY=repository)
    update_named(prom['containers'], yaml.safe_load(proxy))
    for v in [{'name':'metrics-gateway-config','configMap':{'name':gateway['metadata']['name']}},
              {'name':'metrics-gateway-tls','secret':{'secretName':'huahuo-metrics-write-server','defaultMode':288}},
              {'name':'metrics-gateway-tmp','emptyDir':{'sizeLimit':'64Mi'}}]:
        update_named(prom['volumes'], v)
    svc = index['Service','prometheus']['spec']
    update_named(svc['ports'], {'name':'remote-write','port':9443,'targetPort':'remote-write','protocol':'TCP'})

    grafana = index['Deployment','grafana']['spec']['template']['spec']
    refs = [source['configMap'] for volume in grafana['volumes'] for source in volume.get('projected',{}).get('sources',[])
            if any(i.get('key')=='kubernetes-status.json' for i in source.get('configMap',{}).get('items',[]))]
    if len(refs) != 1:
        raise ValueError('Expected one projected Kubernetes dashboard')
    ref = refs[0]
    existing = index['ConfigMap',ref['name']]
    content = existing['data']['kubernetes-status.json']
    if not any(v.get('name') == 'env' for v in json.loads(content)['templating']['list']):
        content = Path(fallback_dashboard).read_text()
    dashboard = configmap('grafana-dashboards-kubernetes', {**existing['data'], 'kubernetes-status.json':content}, TEST_NS)
    docs[docs.index(existing)] = dashboard
    ref['name'] = dashboard['metadata']['name']
    return docs


def main():
    parser = argparse.ArgumentParser()
    modes = parser.add_subparsers(dest='mode', required=True)
    cent = modes.add_parser('central')
    cent.add_argument('--dashboard', required=True)
    cent.add_argument('--client-cn', required=True)
    prod = modes.add_parser('production')
    prod.add_argument('--application-config', required=True)
    prod.add_argument('--receiver', required=True)
    prod.add_argument('--namespace', required=True)
    prod.add_argument('--pull-secret', required=True)
    for mode in (cent, prod):
        mode.add_argument('--image-repository', required=True)
    modes.add_parser('test-permissions')
    opts = parser.parse_args()
    if opts.mode != 'test-permissions' and not re.fullmatch(
            r'[a-z0-9][a-z0-9.-]*(?::[0-9]+)?(?:/[a-z0-9][a-z0-9._-]*)+', opts.image_repository):
        parser.error('Expected a registry and image repository without tag or digest')
    if opts.mode == 'production':
        docs = production(opts.application_config, opts.receiver, opts.namespace, opts.image_repository, opts.pull_secret)
    elif opts.mode == 'central':
        docs = central([d for d in yaml.safe_load_all(sys.stdin) if d], opts.dashboard, opts.client_cn, opts.image_repository)
    else:
        docs = node_permissions('prometheus', TEST_NS)
    yaml.safe_dump_all(docs, sys.stdout, sort_keys=False, allow_unicode=True)


if __name__ == '__main__':
    main()
