#!/usr/bin/python3
"""Fixed Node01 sender. No bot secret, shell execution, retries, or deployment access."""
import base64
import json
import pathlib
import re
import sys
import urllib.error
import urllib.request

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
    if not isinstance(data, dict) or set(data) != {'repository', 'repositoryId', 'runId', 'attempt', 'sha', 'conclusion', 'card'}:
        raise ValueError('INVALID_PAYLOAD')
    if data['repository'] not in REPOSITORIES or data['repositoryId'] != REPOSITORIES[data['repository']]:
        raise ValueError('INVALID_REPOSITORY')
    if any(type(data[key]) is not int or not 0 < data[key] < 2**53 for key in ('repositoryId', 'runId', 'attempt')):
        raise ValueError('INVALID_RUN')
    if not isinstance(data['sha'], str) or not re.fullmatch(r'[a-f0-9]{40}', data['sha']) or data['conclusion'] not in CONCLUSIONS:
        raise ValueError('INVALID_RUN')
    card = data['card']
    if not isinstance(card, dict) or card.get('schema') != '2.0' or not isinstance(card.get('header'), dict) or not isinstance(card.get('body'), dict):
        raise ValueError('INVALID_CARD')
    if len(json.dumps({'card': card}, ensure_ascii=False).encode()) > 11000:
        raise ValueError('INVALID_CARD')
    return data


def receipt_key(data):
    return f"actions:{data['repositoryId']}:{data['runId']}:{data['attempt']}"


def validate_endpoint(endpoint):
    if not re.fullmatch(r'http://192\.168\.251\.97:8080/hooks/v1/github-actions/[A-Za-z0-9_-]{43}/elon/messages', endpoint):
        raise ValueError('INVALID_ENDPOINT')
    return endpoint


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def send(data, endpoint):
    body = json.dumps({'card': data['card']}, ensure_ascii=False, separators=(',', ':')).encode()
    request = urllib.request.Request(validate_endpoint(endpoint), data=body, method='POST', headers={
        'Content-Type': 'application/json', 'Idempotency-Key': receipt_key(data),
    })
    # Native HTTPS/proxy settings are deliberately not inherited for the fixed cluster destination.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=8) as response:
            raw = response.read(8193)
            if len(raw) > 8192:
                raise ValueError('UNCONFIRMED')
            result = json.loads(raw)
            if response.status != 200 or not isinstance(result, dict) or not re.fullmatch(r'wh_[A-Za-z0-9_-]+', result.get('deliveryId', '')):
                raise ValueError('UNCONFIRMED')
    except Exception:
        # Never print provider details or the credential-bearing URL, and never retry uncertain delivery.
        raise ValueError('AUTH_DELIVERY_UNCONFIRMED') from None
    return {'status': 'accepted', 'key': receipt_key(data), 'deliveryId': result['deliveryId']}


def main():
    script = pathlib.Path(sys.argv[1]).read_text()
    if script.count(MARKER) != 1:
        raise ValueError('INVALID_SCRIPT')
    data = decode_payload(script.split(MARKER, 1)[1].strip())
    endpoint = pathlib.Path('/etc/huahuo-auth-notify/endpoint').read_text().strip()
    print(json.dumps(send(data, endpoint), separators=(',', ':')))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('AUTH_NOTIFICATION_FAILED', file=sys.stderr)
        sys.exit(1)
