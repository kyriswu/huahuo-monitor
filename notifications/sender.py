#!/usr/bin/python3
"""Fixed Node01 sender. No bot secret, shell execution, retries, or deployment access."""
import base64
import json
import pathlib
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

REPOSITORIES = {
    'kyriswu/huahuo-server': 1415659399,
    'kyriswu/huahuo-agent': 1427064230,
    'kyriswu/huahuo-monitor': 1466054194,
    'kyriswu/huahuo-funasr': 1460054211,
    'kyriswu/huahuo-auth': 1475357115,
    'kyriswu/huahuo-doc-parse': 1458152419,
}
CONCLUSIONS = {'success', 'failure', 'cancelled', 'timed_out', 'action_required',
               'neutral', 'skipped', 'stale', 'startup_failure'}
MARKER = '# HUAHUO_NOTIFICATION_PAYLOAD\n'


def decode_payload(encoded):
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,16000}', encoded):
        raise ValueError('INVALID_PAYLOAD')
    data = json.loads(base64.urlsafe_b64decode(encoded + '=' * (-len(encoded) % 4)))
    fields = {'repository', 'repositoryId', 'runId', 'attempt', 'sha', 'conclusion', 'card'}
    if not isinstance(data, dict) or set(data) not in (fields, fields | {'progress'}):
        raise ValueError('INVALID_PAYLOAD')
    if data['repository'] not in REPOSITORIES or data['repositoryId'] != REPOSITORIES[data['repository']]:
        raise ValueError('INVALID_REPOSITORY')
    if any(type(data[key]) is not int or not 0 < data[key] < 2**53 for key in ('repositoryId', 'runId', 'attempt')):
        raise ValueError('INVALID_RUN')
    if not isinstance(data['sha'], str) or not re.fullmatch(r'[a-f0-9]{40}', data['sha']):
        raise ValueError('INVALID_RUN')
    card = data['card']
    if not isinstance(card, dict) or card.get('schema') != '2.0' or not isinstance(card.get('header'), dict) or not isinstance(card.get('body'), dict):
        raise ValueError('INVALID_CARD')
    if len(json.dumps({'card': card}, ensure_ascii=False).encode()) > 11000:
        raise ValueError('INVALID_CARD')
    if 'progress' in data:
        progress = data['progress']
        if (data['repository'] != 'kyriswu/huahuo-server' or
                not isinstance(progress, dict) or set(progress) != {'sequence', 'percent', 'final'} or
                type(progress['sequence']) is not int or not 0 < progress['sequence'] < 2**53 or
                type(progress['percent']) is not int or not 0 <= progress['percent'] <= 100 or
                type(progress['final']) is not bool or
                (not progress['final'] and (progress['percent'] == 100 or data['conclusion'] != 'in_progress')) or
                (progress['final'] and data['conclusion'] not in CONCLUSIONS) or
                not isinstance(card.get('config'), dict) or card['config'].get('update_multi') is not True):
            raise ValueError('INVALID_PROGRESS')
    elif data['conclusion'] not in CONCLUSIONS:
        raise ValueError('INVALID_RUN')
    return data


def receipt_key(data):
    return f"actions:{data['repositoryId']}:{data['runId']}:{data['attempt']}"


def deployment_notice(raw):
    if len(raw) > 4096:
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    data = json.loads(raw)
    if not isinstance(data, dict) or set(data) != {'sha', 'attempt', 'status', 'stage', 'finishedAt', 'seconds', 'services'}:
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    sha, attempt = data['sha'], data['attempt']
    if (not isinstance(sha, str) or not re.fullmatch(r'[a-f0-9]{40}', sha)
            or not isinstance(attempt, str) or not re.fullmatch(r'[A-Za-z0-9]{6}', attempt)
            or data['status'] not in ('success', 'failure')):
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    stages = {'verify': '迁移或服务验收', 'gateway-smoke': '入口验收', 'h5-rollout': 'H5 切换',
              'h5-smoke': 'H5 验收', 'record': '发布结果核对'}
    if not isinstance(data['stage'], str) or data['stage'] not in stages:
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    finished, seconds = data['finishedAt'], data['seconds']
    if type(finished) is not int or not 0 <= finished <= 4102444800 or type(seconds) is not int or not 0 <= seconds <= 5100:
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    service_labels = {'api-server': 'API', 'admin': '管理后台', 'worker': '后台任务', 'scheduler': '定时任务', 'h5': 'H5'}
    services = data['services']
    if (not isinstance(services, list) or not 1 <= len(services) <= len(service_labels)
            or not all(isinstance(service, str) and service in service_labels for service in services)
            or len(set(services)) != len(services)):
        raise ValueError('INVALID_DEPLOYMENT_NOTICE')
    success = data['status'] == 'success'
    time = datetime.fromtimestamp(finished, timezone(timedelta(hours=8))).strftime('%m-%d %H:%M:%S')
    minutes, remainder = divmod(seconds, 60)
    duration = f'{minutes} 分 {remainder} 秒' if minutes else f'{remainder} 秒'
    details = ['**涉及服务** ' + '、'.join(service_labels[service] for service in services),
               f'**结束时间（北京时间）** {time} · **用时** {duration}']
    if not success:
        details.append('**失败环节** ' + stages[data['stage']])
    details.append(f'[对应提交](https://github.com/kyriswu/huahuo-server/commit/{sha})')
    card = {'schema': '2.0', 'header': {
        'template': 'green' if success else 'red',
        'title': {'tag': 'plain_text', 'content': '花火 Server · 测试部署' + ('成功' if success else '失败')},
        'subtitle': {'tag': 'plain_text', 'content': f'分支 test · 提交 {sha[:7]}'},
    }, 'body': {'elements': [{'tag': 'markdown', 'content': '\n'.join(details)}]}}
    return card, f'deployment:1415659399:test:{sha}:{attempt}'


def validate_endpoint(endpoint):
    if not re.fullmatch(r'http://192\.168\.251\.97:8080/hooks/v1/github-actions/[A-Za-z0-9_-]{43}/elon/messages', endpoint):
        raise ValueError('INVALID_ENDPOINT')
    return endpoint


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def send(card, key, endpoint, progress=None):
    url = validate_endpoint(endpoint)
    payload = {'card': card}
    if progress is not None:
        url += '/progress'
        payload.update(progress)
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode()
    request = urllib.request.Request(url, data=body, method='PUT' if progress is not None else 'POST', headers={
        'Content-Type': 'application/json', 'Idempotency-Key': key,
    })
    # Native HTTPS/proxy settings are deliberately not inherited for the fixed cluster destination.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=8) as response:
            raw = response.read(8193)
            if len(raw) > 8192:
                raise ValueError('UNCONFIRMED')
            result = json.loads(raw)
            pattern = r'om_[A-Za-z0-9_-]{1,128}' if progress is not None else r'wh_[A-Za-z0-9_-]+'
            if response.status != 200 or not isinstance(result, dict) or not re.fullmatch(pattern, result.get('deliveryId', '')):
                raise ValueError('UNCONFIRMED')
    except Exception:
        # Never print provider details or the credential-bearing URL, and never retry uncertain delivery.
        raise ValueError('AUTH_DELIVERY_UNCONFIRMED') from None
    return {'status': 'accepted', 'key': key, 'deliveryId': result['deliveryId']}


def main():
    if len(sys.argv) != 2:
        raise ValueError('INVALID_ARGUMENTS')
    progress = None
    if sys.argv[1] == '--deployment-stdin':
        card, key = deployment_notice(sys.stdin.buffer.read(4097))
    else:
        script = pathlib.Path(sys.argv[1]).read_text()
        if script.count(MARKER) != 1:
            raise ValueError('INVALID_SCRIPT')
        data = decode_payload(script.split(MARKER, 1)[1].strip())
        card, key = data['card'], receipt_key(data)
        progress = data.get('progress')
    endpoint = pathlib.Path('/etc/huahuo-auth-notify/endpoint').read_text().strip()
    print(json.dumps(send(card, key, endpoint, progress), separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('AUTH_NOTIFICATION_FAILED', file=sys.stderr)
        sys.exit(1)
