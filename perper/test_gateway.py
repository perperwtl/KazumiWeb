import base64,unittest
import gateway as g
class RegressionTests(unittest.TestCase):
 def setUp(self): g.CONFIG.update(key='ab'*32)
 def test_persistent_cookie_signature(self):
  t=g.token(now=100);self.assertTrue(g.valid_token(t,now=101));self.assertFalse(g.valid_token(t,now=100+g.TTL+1));self.assertFalse(g.valid_token(t[:-1]+'X',now=101))
 def test_redirects_stay_local(self):
  for x in ['https://evil.test','//evil.test','/\\evil.test','/\nevil']:self.assertEqual(g.safe_next(x),'/')
  self.assertEqual(g.safe_next('/?episode=1'), '/?episode=1')
 def test_mac_player_metadata(self):
  self.assertEqual(g.extract_media('var player_aaaa={"encrypt":0,"url":"https://cdn.test/1.m3u8"}</script>','https://site.test/ep'), 'https://cdn.test/1.m3u8')
 def test_base64_metadata_and_nested_player(self):
  value=base64.b64encode(b'https%3A%2F%2Fcdn.test%2F1.mp4').decode()
  self.assertEqual(g.extract_media('var player_aaaa={"vod_data":{"name":"test"},"encrypt":2,"url":"'+value+'"}</script>','https://site.test/ep'),'https://cdn.test/1.mp4')
 def test_mxdm_explicit_media(self):
  self.assertEqual(g.extract_media("url: 'https://cdn.test/1.m3u8',",'https://site.test/ep'),'https://cdn.test/1.m3u8')
 def test_episode_page_wrapper_unwrapped(self):
  wrapped='https://pl.girigirilove.com/addons/aplyer/atom.php?key=0&url=https%3A%2F%2Fcdn.test%2Fa%2Fplaylist.m3u8'
  self.assertEqual(g.unwrap_player(wrapped),'https://cdn.test/a/playlist.m3u8')
  for keep in ['https://site.test/play/1-1-1.html','https://site.test/p.php?url=https%3A%2F%2Fx.test%2Fpage.html','https://cdn.test/1.mp4']:
   self.assertEqual(g.unwrap_player(keep),keep)
 def test_sorani_token_refresh_rotates(self):
  import json,tempfile,pathlib
  from unittest.mock import MagicMock,patch
  state=pathlib.Path(tempfile.mkdtemp())/'sorani.json';state.write_text(json.dumps({'accessToken':'old','refreshToken':'r1'}))
  plays=[{'canPlay':False,'message':'请先登录'},{'canPlay':True,'playUrl':'https://cdn.test/a.m3u8'}]
  get=MagicMock(side_effect=lambda url,headers,timeout:MagicMock(json=lambda:{'data':plays.pop(0)}))
  post=MagicMock(return_value=MagicMock(json=lambda:{'data':{'token':'new','refreshToken':'r2'}}))
  with patch.object(g,'SORANI_STATE',state),patch.object(g.requests,'get',get),patch.object(g.requests,'post',post):
   self.assertTrue(g.sorani_play('https://api.test/play',{})['canPlay'])
  self.assertEqual(post.call_args.kwargs['headers']['Authorization'],'Bearer r1')
  self.assertEqual(get.call_args.kwargs['headers']['Authorization'],'Bearer new')
  self.assertEqual(json.loads(state.read_text()),{'accessToken':'new','refreshToken':'r2'})
 def test_no_blind_use_of_encrypted_or_html_url(self):
  for value in ['var player_aaaa={"encrypt":3,"url":"secret"}', 'var player_aaaa={"encrypt":0,"url":"https://parser.test/player.html"}', '<a href="https://ad.test/advert.mp4">ad</a>']:
   self.assertIsNone(g.extract_media(value,'https://site.test/ep'))

class LoginHTTPTests(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  import threading,bcrypt
  from http.server import ThreadingHTTPServer
  g.CONFIG.update(username='test-user',password_hash=bcrypt.hashpw(b'test-password',bcrypt.gensalt(rounds=4)).decode(),key='cd'*32)
  cls.server=ThreadingHTTPServer(('127.0.0.1',0),g.Handler)
  cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()
  cls.url='http://127.0.0.1:'+str(cls.server.server_port)
 @classmethod
 def tearDownClass(cls):cls.server.shutdown();cls.server.server_close()
 def test_login_cookie_survives_new_client_and_logout(self):
  import requests
  r=requests.post(self.url+'/auth/login',data={'username':'test-user','password':'test-password'},headers={'Origin':g.ORIGINS[0]},allow_redirects=False)
  self.assertEqual(r.status_code,303)
  cookie=r.headers['Set-Cookie']
  for flag in ['Secure','HttpOnly','SameSite=Lax','Max-Age='+str(g.TTL),'Path=/']:self.assertIn(flag,cookie)
  self.assertEqual(requests.get(self.url+'/auth/check',headers={'Cookie':cookie.split(';')[0]}).status_code,204)
  self.assertEqual(requests.get(self.url+'/auth/check',headers={'X-Forwarded-Uri':'/api/plugins'},allow_redirects=False).status_code,401)
  r=requests.post(self.url+'/auth/logout',headers={'Origin':g.ORIGINS[0]},allow_redirects=False);self.assertIn('Max-Age=0',r.headers['Set-Cookie'])
 def test_reject_foreign_origin_and_wrong_password(self):
  import requests
  self.assertEqual(requests.post(self.url+'/auth/login',data={'username':'test-user','password':'test-password'},headers={'Origin':'https://evil.test'},allow_redirects=False).status_code,403)
  self.assertEqual(requests.post(self.url+'/auth/login',data={'username':'test-user','password':'wrong'},headers={'Origin':g.ORIGINS[0]},allow_redirects=False).status_code,401)
  self.assertEqual(requests.post(self.url+'/auth/login',data={'username':'test-user','password':'test-password'},headers={'Origin':'https://tv.perperwtl.com'},allow_redirects=False).status_code,303)
 def test_html_has_password_autofill(self):
  import requests
  s=requests.get(self.url+'/auth/login').text
  self.assertIn('autocomplete="username"',s);self.assertIn('autocomplete="current-password"',s)

class MediaValidationTests(unittest.TestCase):
 def test_m3u8_filename_does_not_validate_html(self):
  from unittest.mock import MagicMock,patch
  response=MagicMock();response.__enter__.return_value=response;response.ok=True
  response.iter_content.return_value=iter([b'<!DOCTYPE html><title>403</title>'])
  with patch.object(g.requests,'get',return_value=response):self.assertFalse(g.validate_media('https://cdn.test/index.m3u8','https://site.test'))
 def test_valid_hls_content(self):
  from unittest.mock import MagicMock,patch
  response=MagicMock();response.__enter__.return_value=response;response.ok=True
  response.iter_content.return_value=iter([b'#EXTM3U\n#EXT-X-TARGETDURATION:6\n1.ts'])
  with patch.object(g.requests,'get',return_value=response):self.assertTrue(g.validate_media('https://cdn.test/index.m3u8','https://site.test'))
 def test_alternate_route_preserves_episode_number(self):
  from unittest.mock import MagicMock,patch
  roads={'roads':[{'episodes':[{'src':'/play/123-4-1'},{'src':'/play/123-4-2'}]}]}
  response=MagicMock();response.ok=True;response.url='https://site.test/play/123-4-2';response.text="url: 'https://cdn.test/ep2.m3u8'"
  with patch.object(g,'api',return_value=(200,roads)),patch.object(g.requests,'get',return_value=response) as fetch,patch.object(g,'validate_media',return_value=True):
   self.assertEqual(g.alternate_media('MXdm','https://site.test/play/123-2-2',{'baseUrl':'https://site.test/'}),'https://cdn.test/ep2.m3u8')
   self.assertEqual(fetch.call_args.args[0],'https://site.test/play/123-4-2')

if __name__=='__main__':unittest.main()
