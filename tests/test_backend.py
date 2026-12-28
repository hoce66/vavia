import base64, json, os, sqlite3, subprocess, sys, tempfile, time, unittest, urllib.request, urllib.error
from stellar_sdk import Keypair
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class Backend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.mkdtemp(); cls.db=os.path.join(cls.tmp,'v.db')
        env={**os.environ,'VAVIA_DB':cls.db,'VAVIA_DATA_KEY':'11'*32,'PORT':'18787'}
        cls.proc=subprocess.Popen([sys.executable,os.path.join(ROOT,'server/app.py')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        cls.base='http://127.0.0.1:18787'; cls.kp={r:Keypair.random() for r in ['buyer','seller','supplier','arbiter','owner','support','agent','stranger']}
        for _ in range(50):
            try: cls.call('GET','/health'); break
            except Exception: time.sleep(.1)
        cls.tokens={}
        for role,kp in cls.kp.items():
            ch=cls.call('POST','/auth/challenge',{'address':kp.public_key})
            sig=base64.b64encode(kp.sign(ch['message'].encode())).decode()
            cls.tokens[role]=cls.call('POST','/auth/login',{'address':kp.public_key,'signature':sig})['token']
        with sqlite3.connect(cls.db) as c:
            for role in ['buyer','seller','supplier','arbiter']:
                c.execute('insert into memberships values(?,?,2)',(cls.kp[role].public_key,role))
            for role in ['owner','support','agent']:
                c.execute('insert into memberships values(?,?,null)',(cls.kp[role].public_key,role))
    @classmethod
    def tearDownClass(cls): cls.proc.terminate()
    @classmethod
    def call(cls,method,path,data=None,role=None):
        req=urllib.request.Request(cls.base+path,method=method,data=json.dumps(data).encode() if data is not None else None,headers={'Content-Type':'application/json',**( {'Authorization':'Bearer '+cls.tokens[role]} if role else {})})
        try:
            with urllib.request.urlopen(req) as r: return json.loads(r.read())
        except urllib.error.HTTPError as e:
            return {'status':e.code,**json.loads(e.read())}
    def test_roles_and_negative_controls(self):
        c=self.call('POST','/campaigns',{'campaign_id':2,'supplier':self.kp['supplier'].public_key,'arbiter':self.kp['arbiter'].public_key,'title':'Hoodie','terms_hash':'ab'*32},'seller')
        self.assertEqual(c['campaign_id'],2)
        self.assertEqual(self.call('POST','/campaigns',{'campaign_id':3,'arbiter':'x','title':'No','terms_hash':'ab'*32},'buyer')['status'],403)
        order=self.call('POST','/orders',{'campaign_id':2,'variant_id':0,'qty':1,'amount_stroops':1000000},'buyer'); oid=order['order_id']
        self.assertEqual(self.call('POST','/survey',{'order_id':oid,'survey':{'address':'Secret Street 1','phone':'123'}},'buyer')['stored'],'encrypted')
        for role in ['buyer','seller','supplier']:
            self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role=role)['data']['address'],'Secret Street 1')
        for role in ['owner','support','agent','arbiter','stranger']:
            self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role=role)['status'],403,role)
        with sqlite3.connect(self.db) as conn:
            raw=conn.execute('select ciphertext from surveys').fetchone()[0]
            self.assertNotIn(b'Secret Street',raw)
        ship=self.call('POST','/tracking',{'order_id':oid,'carrier':'DHL','tracking_number':'TRACK123'},'supplier')
        self.assertIn('shipment_hash',ship)
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='buyer')['data'],'TRACK123')
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='support')['status'],403)
        self.assertEqual(self.call('POST','/tracking',{'order_id':oid,'carrier':'X','tracking_number':'Y','tracking_url':'http://evil.example'},'seller')['status'],400)
        self.assertTrue(any(n['kind']=='shipped' for n in self.call('GET','/notifications',role='buyer')['notifications']))
        ticket=self.call('POST','/tickets',{'campaign_id':2,'order_id':oid,'subject':'Help','message':'Where is it?'},'buyer')
        self.assertEqual(self.call('POST','/tickets/reply',{'ticket_id':ticket['ticket_id'],'message':'Checking'},'support')['ok'],True)
        self.assertEqual(self.call('POST','/tickets/reply',{'ticket_id':ticket['ticket_id'],'message':'spy'},'stranger')['status'],403)
        self.assertEqual(self.call('GET','/owner/summary',role='owner')['orders'],1)
        self.assertEqual(self.call('GET','/owner/summary',role='buyer')['status'],403)
        ev=self.call('POST','/arbiter/evidence',{'campaign_id':2},'arbiter')
        self.assertFalse(ev['private_survey_included'])
        self.assertEqual(self.call('POST','/arbiter/evidence',{'campaign_id':2},'agent')['status'],403)
if __name__=='__main__': unittest.main()
