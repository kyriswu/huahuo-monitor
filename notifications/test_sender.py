import base64
import importlib.util
import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = pathlib.Path(__file__).parent
spec = importlib.util.spec_from_file_location('sender', ROOT / 'sender.py')
sender = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sender)


def payload(**patch):
    return dict(repository='kyriswu/huahuo-server', repositoryId=1415659399,
                runId=17, attempt=1, sha='a' * 40, conclusion='success',
                card={'schema': '2.0', 'header': {}, 'body': {'elements': []}}, **patch)


class SenderTests(unittest.TestCase):
    def test_valid_payload_and_stable_receipt_key(self):
        data = payload()
        encoded = base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip('=')
        self.assertEqual(sender.decode_payload(encoded), data)
        self.assertEqual(sender.receipt_key(data), 'actions:1415659399:17:1')

    def test_rejects_bad_identity_and_unbounded_or_ambiguous_payload(self):
        for patch in ({'repositoryId': 7}, {'repository': 'other/huahuo-server'},
                      {'runId': True}, {'attempt': 0}, {'sha': 'bad'},
                      {'conclusion': 'running'}, {'card': {'text': 'x' * 20000}}):
            data = payload()
            data.update(patch)
            encoded = base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip('=')
            with self.assertRaises(ValueError):
                sender.decode_payload(encoded)
        for encoded in ('a\nb', '$(touch /tmp/never)', 'a' * 16001):
            with self.assertRaises(ValueError):
                sender.decode_payload(encoded)

    def test_deployment_card_is_brief_and_has_its_own_receipt_key(self):
        data = dict(sha='a' * 40, attempt='b23456', status='success',
                    finishedAt=1796860800, seconds=69, services=['api-server', 'admin'], stage='record')
        card, key = sender.deployment_notice(json.dumps(data).encode())
        self.assertEqual(key, 'deployment:1415659399:test:' + 'a' * 40 + ':b23456')
        self.assertEqual(card['header']['title']['content'], '花火 Server · 测试部署成功')
        body = json.dumps(card, ensure_ascii=False)
        for text in ('test', 'aaaaaaa', 'API、管理后台', '1 分 9 秒', 'https://github.com/kyriswu/huahuo-server/commit/'):
            self.assertIn(text, body)
        self.assertNotIn('Node01', body)

    def test_deployment_notice_rejects_unbounded_or_unrecognized_fields(self):
        data = dict(sha='a' * 40, attempt='b23456', status='failure',
                    finishedAt=1796860800, seconds=69, services=['worker'], stage='verify')
        card, key = sender.deployment_notice(json.dumps(data).encode())
        self.assertEqual(card['header']['title']['content'], '花火 Server · 测试部署失败')
        self.assertIn('涉及服务', json.dumps(card, ensure_ascii=False))
        for patch in ({'services': ['other']}, {'services': ['worker', 'worker']},
                      {'status': 'skipped'}, {'seconds': -1}, {'seconds': True}, {'sha': 'main'},
                      {'stage': 'unknown'}, {'attempt': 'bad'}, {'endpoint': 'unexpected'}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                sender.deployment_notice(json.dumps(data | patch).encode())

    def test_tail_is_never_interpreted_as_shell_even_when_exec_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = pathlib.Path(tmp) / 'injected'
            script = pathlib.Path(tmp) / 'command.sh'
            for executable in ('/bin/true', '/nonexistent-executable'):
                script.write_text('#!/bin/bash\nset -euo pipefail\nexec ' + executable + '\n'
                                  '# HUAHUO_NOTIFICATION_PAYLOAD\n'
                                  + 'touch ' + str(marker) + '\nunterminated "$(touch ' + str(marker) + ')')
                subprocess.run(['/bin/bash', str(script)], capture_output=True, check=False)
                self.assertFalse(marker.exists())

    def test_rejects_any_endpoint_other_than_the_fixed_internal_project_channel(self):
        good = 'http://192.168.251.97:8080/hooks/v1/github-actions/' + 'k' * 43 + '/elon/messages'
        self.assertEqual(sender.validate_endpoint(good), good)
        for url in (good.replace('github-actions', 'huahuo-server'), good + '?x=1',
                    good.replace('192.168.251.97:8080', 'other:8080')):
            with self.assertRaises(ValueError):
                sender.validate_endpoint(url)

    def test_progress_uses_the_same_key_and_requires_an_application_message_id(self):
        data = payload(progress={'sequence': 27, 'percent': 33, 'final': False})
        data['conclusion'] = 'in_progress'
        data['card']['config'] = {'update_multi': True}
        encoded = base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip('=')
        self.assertEqual(sender.decode_payload(encoded), data)
        endpoint = 'http://192.168.251.97:8080/hooks/v1/github-actions/' + 'k' * 43 + '/elon/messages'
        response = MagicMock(status=200)
        response.read.return_value = b'{"deliveryId":"om_ci_card"}'
        with patch.object(sender.urllib.request, 'build_opener') as opener:
            opener.return_value.open.return_value.__enter__.return_value = response
            result = sender.send(data['card'], sender.receipt_key(data), endpoint, data['progress'])
            request = opener.return_value.open.call_args.args[0]
            self.assertEqual(request.get_method(), 'PUT')
            self.assertEqual(request.full_url, endpoint + '/progress')
            self.assertEqual(json.loads(request.data)['percent'], 33)
            self.assertEqual(result['deliveryId'], 'om_ci_card')
            response.read.return_value = b'{"deliveryId":"wh_not_a_message"}'
            with self.assertRaisesRegex(ValueError, 'UNCONFIRMED'):
                sender.send(data['card'], sender.receipt_key(data), endpoint, data['progress'])


if __name__ == '__main__':
    unittest.main()
