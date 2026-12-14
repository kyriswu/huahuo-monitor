import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


script = Path(__file__).with_name('reconcile-proxy-whitelist.sh')
gateway_ip = '172.16.71.167'
stale_ip = '172.16.71.179'


class ProxyWhitelistTests(unittest.TestCase):
    def reconcile(self, addresses, whitelist, mode='--periodic', rolling=False):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            kubectl = root / 'kubectl'
            kubectl.write_text('''#!/bin/bash
case " $* " in
    *" get --raw /api/v1/namespaces/ns-monitoring/endpoints/grafana-auth "*) cat "$FIXTURE/endpoints.json";;
    *" get deployment grafana "*) cat "$FIXTURE/deploy.json";;
    *" patch deployment grafana "*)
        while [[ $# -gt 1 && $1 != --patch ]]; do shift; done
        printf '%s\\n' "$2" > "$FIXTURE/patch.json";;
    *) exit 2;;
esac
''')
            kubectl.chmod(0o700)
            (root / 'endpoints.json').write_text(json.dumps({'subsets': [{'addresses': [
                {'ip': ip, 'targetRef': {'kind': 'Pod', 'name': 'grafana-auth-' + str(i)}}
                for i, ip in enumerate(addresses)
            ]}]}))
            env = [{'name': 'GF_AUTH_PROXY_ENABLED', 'value': 'true'}]
            if whitelist is not None:
                env.append({'name': 'GF_AUTH_PROXY_WHITELIST', 'value': whitelist})
            deployment = {
                'metadata': {'generation': 5, 'resourceVersion': '500'},
                'status': {'observedGeneration': 4 if rolling else 5, 'availableReplicas': 1},
                'spec': {'replicas': 1, 'template': {'spec': {'containers': [{'name': 'grafana', 'env': env}]}}},
            }
            (root / 'deploy.json').write_text(json.dumps(deployment))
            shell_env = dict(os.environ, PATH=temp + os.pathsep + os.environ['PATH'], FIXTURE=temp)
            result = subprocess.run(['bash', str(script), mode, 'test-fixture'],
                                    env=shell_env, text=True, capture_output=True, timeout=10)
            patch = root / 'patch.json'
            return result.returncode, json.loads(patch.read_text()) if patch.exists() else None

    def test_periodic_sync_replaces_only_the_stale_whitelist(self):
        status, patch = self.reconcile([gateway_ip], stale_ip)
        self.assertEqual(status, 0)
        self.assertEqual(patch, [
            {'op': 'test', 'path': '/metadata/resourceVersion', 'value': '500'},
            {'op': 'replace', 'path': '/spec/template/spec/containers/0/env/1',
             'value': {'name': 'GF_AUTH_PROXY_WHITELIST', 'value': gateway_ip}},
        ])

    def test_stable_or_unready_gateway_does_not_trigger_rollout(self):
        for addresses, whitelist, rolling in [([gateway_ip], gateway_ip, False), ([], stale_ip, False),
                                             ([gateway_ip, stale_ip], stale_ip, False),
                                             ([gateway_ip], stale_ip, True)]:
            with self.subTest(addresses=addresses, whitelist=whitelist, rolling=rolling):
                self.assertEqual(self.reconcile(addresses, whitelist, rolling=rolling), (0, None))

    def test_deploy_bootstraps_the_whitelist_and_requires_a_gateway(self):
        status, patch = self.reconcile([gateway_ip], None, mode='--deploy', rolling=True)
        self.assertEqual(status, 0)
        self.assertEqual(patch[1], {'op': 'add', 'path': '/spec/template/spec/containers/0/env/-',
                                    'value': {'name': 'GF_AUTH_PROXY_WHITELIST', 'value': gateway_ip}})
        self.assertEqual(self.reconcile([], stale_ip, mode='--deploy'), (1, None))


if __name__ == '__main__':
    unittest.main()
