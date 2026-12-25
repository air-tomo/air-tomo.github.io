"""TestFlight の外部テストを App Store Connect API で進める（GitHub Actions から実行）。
1. 外部テスト用グループを探す（無ければ作る）
2. 一番新しいビルドを処理完了まで待ってグループに入れ、外部テストの審査に出す（済みなら飛ばす）
3. テスターのメールをグループに加える（Apple が招待メールを送る。審査が通る前に加えても、通った時点で届く）
メールアドレスはログに出さない。環境変数: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, TESTER_EMAIL（任意）"""
import os, re, sys, time, json, urllib.request, urllib.error, urllib.parse
import jwt  # PyJWT

BUNDLE = 'io.github.airtomo.golfreplay'
GROUP = '外部テスト'
API = 'https://api.appstoreconnect.apple.com/v1'


def pem(t):
    t = t.replace('\\n', '\n')
    m = re.search(r'-----BEGIN [A-Z ]*PRIVATE KEY-----(.*?)-----END', t, re.S)
    b = re.sub(r'[^A-Za-z0-9+/=]', '', m.group(1) if m else t)
    return '-----BEGIN PRIVATE KEY-----\n' + '\n'.join(b[i:i + 64] for i in range(0, len(b), 64)) + '\n-----END PRIVATE KEY-----\n'


KEY = pem(os.environ['ASC_KEY_P8'])


def token():
    now = int(time.time())
    return jwt.encode({'iss': os.environ['ASC_ISSUER_ID'], 'iat': now, 'exp': now + 1100, 'aud': 'appstoreconnect-v1'},
                      KEY, algorithm='ES256', headers={'kid': os.environ['ASC_KEY_ID'], 'typ': 'JWT'})


def call(method, path, body=None, ok=(200, 201, 204)):
    req = urllib.request.Request(path if path.startswith('http') else API + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': 'Bearer ' + token(), 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: d = json.loads(raw)
        except Exception: d = {'raw': raw.decode(errors='ignore')[:500]}
        if e.code not in ok:
            print('  API %s %s -> %d %s' % (method, path.split('?')[0], e.code,
                  '; '.join(x.get('detail', x.get('title', '')) for x in d.get('errors', [])) or d))
        return e.code, d


s, d = call('GET', '/apps?filter[bundleId]=' + BUNDLE)
if not d.get('data'): sys.exit('アプリが見つからない: ' + BUNDLE)
app = d['data'][0]['id']
print('app', d['data'][0]['attributes']['name'])

s, d = call('GET', '/betaGroups?filter[app]=%s&limit=50' % app)
d0 = d.get('data', [])
groups = [g for g in d0 if not g['attributes'].get('isInternalGroup')]
for g in d.get('data', []): print('group:', g['attributes']['name'], 'internal' if g['attributes'].get('isInternalGroup') else 'external')
g = next((x for x in groups if x['attributes']['name'] == GROUP), groups[0] if groups else None)
if g is None:
    s, d = call('POST', '/betaGroups', {'data': {'type': 'betaGroups', 'attributes': {'name': GROUP},
                                                 'relationships': {'app': {'data': {'type': 'apps', 'id': app}}}}})
    g = d['data']
gid = g['id']
print('external group:', g['attributes']['name'])

# 一番新しいビルド（BUILD を指定したらその番号が現れて処理が終わるまで、最大 60 分待つ）
want = os.environ.get('BUILD', '').strip()
for i in range(120):
    s, d = call('GET', '/builds?filter[app]=%s&sort=-uploadedDate&limit=1' % app)
    b = d['data'][0]; a = b['attributes']
    if (not want or a['version'] == want) and a['processingState'] != 'PROCESSING': break
    if i % 10 == 0: print('waiting for build', want or a['version'], '(latest:', a['version'], a['processingState'] + ')')
    time.sleep(30)
else:
    sys.exit('ビルドが現れない / 処理が終わらない')
bid = b['id']
print('build', a['version'], a['processingState'], 'expired' if a.get('expired') else '')
if a['processingState'] != 'VALID': sys.exit('ビルドが使えない状態: ' + a['processingState'])
if a.get('usesNonExemptEncryption') is None:
    call('PATCH', '/builds/' + bid, {'data': {'type': 'builds', 'id': bid, 'attributes': {'usesNonExemptEncryption': False}}})

# アプリの説明（外部テストの審査に必要）
DESC = ('練習場で撮りっぱなしにした動画から、打ったところだけを自動で切り出して1本のスイング集にします。'
        '骨格を見てフォームをチェックし、直すところと練習方法を教えます。動画は端末の中だけで処理し、外部に送りません。')
PRIVACY = 'https://air-tomo.github.io/golf/privacy.html'
s2, d2 = call('GET', '/apps/%s/betaAppLocalizations' % app)
have2 = {x['attributes']['locale']: x['id'] for x in d2.get('data', [])}
for loc in ('ja', 'en-US'):
    attrs = {'description': DESC, 'privacyPolicyUrl': PRIVACY}
    if loc in have2:
        s2, _ = call('PATCH', '/betaAppLocalizations/' + have2[loc], {'data': {'type': 'betaAppLocalizations', 'id': have2[loc], 'attributes': attrs}})
    else:
        s2, _ = call('POST', '/betaAppLocalizations', {'data': {'type': 'betaAppLocalizations', 'attributes': dict(attrs, locale=loc),
                                                              'relationships': {'app': {'data': {'type': 'apps', 'id': app}}}}}, ok=(201, 409))
    print('beta app description', loc + ':', s2)

# テストしてほしいこと（日本語）
s, d = call('GET', '/builds/%s/betaBuildLocalizations' % bid)
WHAT = ('練習場で撮った動画を選んで「スイングを検出する」を押すと、打ったところだけを切り出します。'
        '「フォームチェック」で骨格（黄）と理想の位置（緑）が出るか、判定が実感と合うかを見てください。'
        '切り出し漏れ・余計な場面・判定のずれがあれば、元動画の時間と一緒に教えてください。')
have = {x['attributes']['locale']: x['id'] for x in d.get('data', [])}
for loc in ('ja', 'en-US'):
    if loc in have:
        call('PATCH', '/betaBuildLocalizations/' + have[loc], {'data': {'type': 'betaBuildLocalizations', 'id': have[loc], 'attributes': {'whatsNew': WHAT}}})
    else:
        call('POST', '/betaBuildLocalizations', {'data': {'type': 'betaBuildLocalizations', 'attributes': {'locale': loc, 'whatsNew': WHAT},
                                                          'relationships': {'build': {'data': {'type': 'builds', 'id': bid}}}}}, ok=(201, 409))

# 内部テスト用グループが無ければ作り、App Store Connect の利用者（持ち主・管理者）をテスターにする。
# 内部テストは審査なしで、すぐ TestFlight に出る。メールアドレスはログに出さない。
if not [x for x in d0 if x['attributes'].get('isInternalGroup')]:
    s, gnew = call('POST', '/betaGroups', {'data': {'type': 'betaGroups',
                   'attributes': {'name': '内部テスト', 'isInternalGroup': True, 'hasAccessToAllBuilds': True},
                   'relationships': {'app': {'data': {'type': 'apps', 'id': app}}}}}, ok=(201,))
    print('internal group created:', s)
    if s == 201:
        d0.append(gnew['data'])
for ig in [x for x in d0 if x['attributes'].get('isInternalGroup')]:
    s, us = call('GET', '/users?limit=50')
    for u in us.get('data', []):
        at = u['attributes']
        roles = at.get('roles') or []
        if not ({'ACCOUNT_HOLDER', 'ADMIN'} & set(roles)) or not at.get('username'):
            continue
        s, _ = call('POST', '/betaTesters', {'data': {'type': 'betaTesters',
                    'attributes': {'email': at['username'], 'firstName': at.get('firstName') or '', 'lastName': at.get('lastName') or ''},
                    'relationships': {'betaGroups': {'data': [{'type': 'betaGroups', 'id': ig['id']}]}}}}, ok=(201, 409))
        print('internal tester', '/'.join(roles) + ':', 'already' if s == 409 else s)

# 内部グループ（審査なしですぐ配信される）にも入れる
for ig in [x for x in d0 if x['attributes'].get('isInternalGroup')]:
    s, _ = call('POST', '/betaGroups/%s/relationships/builds' % ig['id'], {'data': [{'type': 'builds', 'id': bid}]})
    print('build added to internal group', ig['attributes']['name'] + ':', s)

s, d = call('POST', '/betaGroups/%s/relationships/builds' % gid, {'data': [{'type': 'builds', 'id': bid}]})
print('build added to group:', s)

s, d = call('GET', '/builds/%s/betaAppReviewSubmission' % bid)
state = (d.get('data') or {}).get('attributes', {}).get('betaReviewState')
if state:
    print('beta review:', state)
else:
    s, d = call('POST', '/betaAppReviewSubmissions', {'data': {'type': 'betaAppReviewSubmissions',
                                                               'relationships': {'build': {'data': {'type': 'builds', 'id': bid}}}}})
    print('beta review submitted:', s, (d.get('data') or {}).get('attributes', {}).get('betaReviewState', ''))

email = os.environ.get('TESTER_EMAIL', '').strip()
if email:
    s, d = call('POST', '/betaTesters', {'data': {'type': 'betaTesters', 'attributes': {'email': email, 'firstName': 'Tester', 'lastName': 'TR'},
                                                  'relationships': {'betaGroups': {'data': [{'type': 'betaGroups', 'id': gid}]}}}}, ok=(201, 409))
    if s == 409:
        s2, d2 = call('GET', '/betaTesters?filter[email]=' + urllib.parse.quote(email))
        if d2.get('data'):
            tid = d2['data'][0]['id']
            s, d = call('POST', '/betaGroups/%s/relationships/betaTesters' % gid, {'data': [{'type': 'betaTesters', 'id': tid}]})
    print('tester in external group:', 'already' if s == 409 else s, '(Apple sends the invite / new-build notice once the build passes beta review)')
