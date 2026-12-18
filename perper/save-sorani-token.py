"""Save the sorani login copied from the browser: pbpaste | ssh ... python3 /opt/kazumi/save-sorani-token.py"""
import base64, json, os, sys, time
data = json.loads(sys.stdin.read())
pair = {'accessToken': data['accessToken'].strip(), 'refreshToken': data['refreshToken'].strip()}
os.umask(0o077)
with open('/var/lib/kazumi-gateway/sorani.json', 'w') as f: json.dump(pair, f)
for name, value in pair.items():
    try:
        part = value.split('.')[1]; exp = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))['exp']
        print(name, 'expires in %.1f days' % ((exp - time.time()) / 86400))
    except (IndexError, KeyError, ValueError): print(name, 'saved (expiry unknown)')
print('saved')
