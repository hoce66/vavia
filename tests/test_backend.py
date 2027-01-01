import base64, json, os, sqlite3, subprocess, sys, tempfile, time, unittest, urllib.request, urllib.error
from stellar_sdk import Keypair
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class Backend(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.mkdtemp(); cls.db=os.path.join(cls.tmp,'v.db')
        env={**os.environ,'VAVIA_DB':cls.db,'VAVIA_DATA_KEY':'11'*32,'PORT':'18787','VAVIA_ENABLE_LEGACY_BACKEND':'1'}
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
    def test_auth_providers_honest_and_wallet_first(self):
        providers=self.call('GET','/auth/providers')
        self.assertTrue(providers['wallet_required_for_funds'])
        self.assertTrue(providers['freighter']['configured'])
        for name in ['google','x','discord']:
            self.assertFalse(providers['social'][name]['configured'])
            self.assertIn('never fund authority',providers['social'][name]['purpose'])
            self.assertEqual(self.call('POST',f'/auth/oauth/{name}/link-start',{},'buyer')['status'],501)
            self.assertEqual(self.call('POST',f'/auth/oauth/{name}/link-start',{})['status'],401)
        self.assertEqual(self.call('GET','/me/identities',role='buyer')['identities'],[])
    def test_roles_and_negative_controls(self):
        c=self.call('POST','/campaigns',{'campaign_id':2,'supplier':self.kp['supplier'].public_key,'arbiter':self.kp['arbiter'].public_key,'title':'Orbit Hoodie, Batch 01','terms_hash':'ab'*32,'soft_units':120,'soft_funds_stroops':5040000000,'hard_units':180,'hard_funds_stroops':7560000000,'phase':'open','variants':[{'name':'Midnight Navy','price':42,'quota':180,'claimed':96}]},'seller')
        self.assertEqual(c['campaign_id'],2)
        self.assertEqual(self.call('POST','/campaigns',{'campaign_id':2,'arbiter':self.kp['arbiter'].public_key,'title':'Hijack','terms_hash':'ab'*32},'buyer')['status'],403)
        seller_pub=base64.b64encode(b'S'*32).decode(); seller_fp='a'*32
        self.assertEqual(self.call('POST','/me/encryption-key',{'public_key':seller_pub,'fingerprint':seller_fp},'seller')['private_key_stored'],False)
        self.assertEqual(self.call('GET','/public/campaigns/2/seller-key')['fingerprint'],seller_fp)
        order=self.call('POST','/orders',{'campaign_id':2,'variant_id':0,'qty':96,'amount_stroops':4032000000},'buyer'); oid=order['order_id']
        featured=self.call('GET','/public/featured')['campaign']
        self.assertEqual((featured['units'],featured['buyers'],featured['raised_stroops'],featured['soft_units'],featured['hard_units']),(96,1,4032000000,120,180))
        self.assertNotIn('survey',featured); self.assertNotIn('tracking',featured)
        self.assertEqual(self.call('GET','/me/orders',role='buyer')['orders'][0]['id'],oid)
        self.assertEqual(self.call('GET','/owner/campaigns',role='owner')['private_data_included'],False)
        self.assertEqual(self.call('GET','/owner/campaigns',role='buyer')['status'],403)
        self.assertEqual(self.call('POST','/survey',{'order_id':oid,'survey':{'address':'Secret Street 1','phone':'123'}},'buyer')['status'],400)
        encrypted={'version':1,'algorithm':'x25519-hkdf-sha256-aes-256-gcm','ephemeral_public_key':base64.b64encode(b'E'*32).decode(),'nonce':base64.b64encode(b'N'*12).decode(),'ciphertext':base64.b64encode(b'ciphertext-only').decode(),'seller_key_fingerprint':seller_fp,'mode':'delivery'}
        stored=self.call('POST','/survey',{'order_id':oid,'encrypted':encrypted},'buyer')
        self.assertEqual(stored['stored'],'ciphertext-only'); self.assertFalse(stored['server_can_decrypt'])
        got=self.call('GET',f'/survey?order_id={oid}',role='seller')
        self.assertEqual(got['encrypted']['ciphertext'],encrypted['ciphertext']); self.assertFalse(got['server_can_decrypt'])
        for role in ['buyer','supplier','owner','support','agent','arbiter','stranger']:
            self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role=role)['status'],403,role)
        with sqlite3.connect(self.db) as conn:
            raw=conn.execute('select ciphertext from surveys').fetchone()[0]
            self.assertNotIn(b'Secret Street',raw); self.assertNotIn(b'123',raw)
        ship=self.call('POST','/tracking',{'order_id':oid,'carrier':'DHL','tracking_number':'TRACK123'},'seller')
        self.assertIn('shipment_hash',ship)
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='buyer')['data'],'TRACK123')
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='support')['status'],403)
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='owner')['status'],403)
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='supplier')['status'],403)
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
        received=self.call('POST','/orders/received',{'order_id':oid},'buyer')
        self.assertFalse(received['private_data_deleted'])
        self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role='seller')['encrypted']['ciphertext'],encrypted['ciphertext'])
        self.assertEqual(self.call('POST','/disputes',{'order_id':oid},'buyer')['dispute'],'open')
        with sqlite3.connect(self.db) as conn:
            conn.execute('update orders set dispute_deadline=1 where id=?',(oid,))
            conn.execute('update surveys set delete_after=1 where order_id=?',(oid,))
        self.call('GET','/health')
        self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role='seller')['encrypted']['ciphertext'],encrypted['ciphertext'])
        self.assertEqual(self.call('POST','/disputes/resolve',{'order_id':oid,'tx_hash':'cd'*32},'arbiter')['private_data_deleted'],True)
        self.assertEqual(self.call('GET',f'/survey?order_id={oid}',role='seller')['status'],404)
        self.assertEqual(self.call('GET',f'/tracking?order_id={oid}',role='buyer')['status'],404)
        aggregate=self.call('POST','/campaigns/complete',{'campaign_id':2,'tx_hashes':['ef'*32]},'seller')
        self.assertFalse(aggregate['personal_data_included'])
        public_aggregate=self.call('GET','/public/aggregate/2')
        self.assertEqual((public_aggregate['buyers'],public_aggregate['units'],public_aggregate['volume_stroops']),(1,96,4032000000))
        for forbidden in ['address','name','phone','tracking','survey','buyer']:
            self.assertNotIn(forbidden,public_aggregate)
        # Pickup code path on a second order: hash verified by seller, retention until dispute deadline.
        order2=self.call('POST','/orders',{'campaign_id':2,'variant_id':0,'qty':1,'amount_stroops':420000000},'buyer'); oid2=order2['order_id']
        import hashlib
        context=f'vavia-order:{oid2}:campaign:2'; code='ABCDE-23456'
        pickup={**encrypted,'mode':'pickup','pickup_hash':hashlib.sha256(f'{context}:{code}'.encode()).hexdigest()}
        self.assertEqual(self.call('POST','/survey',{'order_id':oid2,'encrypted':pickup},'buyer')['stored'],'ciphertext-only')
        self.assertEqual(self.call('POST','/pickup/verify',{'order_id':oid2,'pickup_code':'WRONG-CODE'},'seller')['status'],403)
        self.assertEqual(self.call('POST','/pickup/verify',{'order_id':oid2,'pickup_code':code},'owner')['status'],403)
        verified=self.call('POST','/pickup/verify',{'order_id':oid2,'pickup_code':code},'seller')
        self.assertTrue(verified['pickup_verified']); self.assertFalse(verified['private_data_deleted'])
        with sqlite3.connect(self.db) as conn:
            conn.execute('update orders set dispute_deadline=1 where id=?',(oid2,))
            conn.execute('update surveys set delete_after=1 where order_id=?',(oid2,))
        self.call('GET','/health')
        self.assertEqual(self.call('GET',f'/survey?order_id={oid2}',role='seller')['status'],404)
if __name__=='__main__': unittest.main()
