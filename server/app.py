"""Vavia off-chain API. Funds stay in the Stellar contract.

Auth: wallet signs a one-time challenge. Private survey/tracking data is
AES-GCM encrypted with a per-order key wrapped by VAVIA_DATA_KEY (32 bytes hex).
Production must put the wrapping key in KMS and run behind HTTPS.
"""
import base64, hashlib, hmac, json, os, secrets, sqlite3, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
from Crypto.Cipher import AES
from stellar_sdk import Keypair

ROLES = {'buyer','seller','supplier','arbiter','owner','support','agent'}
DB = os.environ.get('VAVIA_DB', 'vavia.db')
MASTER = bytes.fromhex(os.environ.get('VAVIA_DATA_KEY', '00'*32))
if len(MASTER) != 32: raise SystemExit('VAVIA_DATA_KEY must be 32 bytes hex')

def db():
    c = sqlite3.connect(DB); c.row_factory = sqlite3.Row; return c

def init():
    with db() as c:
        c.executescript('''
        create table if not exists users(address text primary key, created_at int);
        create table if not exists memberships(address text, role text, campaign_id int, primary key(address,role,campaign_id));
        create table if not exists challenges(address text primary key, nonce text, expires int);
        create table if not exists sessions(token text primary key, address text, expires int);
        create table if not exists campaigns(campaign_id int primary key, seller text, supplier text, arbiter text, title text, description text, image_url text, terms_hash text);
        create table if not exists orders(id text primary key, campaign_id int, buyer text, variant_id int, qty int, amount_stroops int, receipt text unique);
        create table if not exists surveys(order_id text primary key, ciphertext blob, nonce blob, wrapped_key blob, wrap_nonce blob, survey_hash text, delete_after int);
        create table if not exists tracking(order_id text primary key, carrier text, ciphertext blob, nonce blob, wrapped_key blob, wrap_nonce blob, tracking_url text, shipment_hash text);
        create table if not exists notifications(id text primary key, address text, campaign_id int, kind text, title text, body text, read_at int, created_at int);
        create table if not exists tickets(id text primary key, opener text, campaign_id int, order_id text, subject text, status text, assigned text, created_at int);
        create table if not exists ticket_messages(id text primary key, ticket_id text, author text, role text, body text, created_at int);
        create table if not exists audit(id integer primary key autoincrement, actor text, role text, action text, campaign_id int, order_id text, created_at int);
        ''')

def enc(plain: bytes):
    key = secrets.token_bytes(32); nonce = secrets.token_bytes(12)
    ct, tag = AES.new(key, AES.MODE_GCM, nonce=nonce).encrypt_and_digest(plain)
    wn = secrets.token_bytes(12)
    wk, wtag = AES.new(MASTER, AES.MODE_GCM, nonce=wn).encrypt_and_digest(key)
    return ct+tag, nonce, wk+wtag, wn

def dec(ct, nonce, wrapped, wn):
    key = AES.new(MASTER, AES.MODE_GCM, nonce=wn).decrypt_and_verify(wrapped[:-16], wrapped[-16:])
    return AES.new(key, AES.MODE_GCM, nonce=nonce).decrypt_and_verify(ct[:-16], ct[-16:])

class Api(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send_json(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code)
        self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def body(self):
        return json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or b'{}')
    def user(self):
        token = self.headers.get('Authorization','').removeprefix('Bearer ')
        with db() as c:
            r = c.execute('select address from sessions where token=? and expires>?', (token, int(time.time()))).fetchone()
        return r['address'] if r else None
    def has_role(self, address, role, campaign_id=None):
        with db() as c:
            if campaign_id is None:
                r = c.execute('select 1 from memberships where address=? and role=?', (address,role)).fetchone()
            else:
                r = c.execute('select 1 from memberships where address=? and role=? and (campaign_id=? or campaign_id is null)', (address,role,campaign_id)).fetchone()
        return bool(r)
    def audit(self, actor, role, action, campaign_id=None, order_id=None):
        with db() as c: c.execute('insert into audit(actor,role,action,campaign_id,order_id,created_at) values(?,?,?,?,?,?)',(actor,role,action,campaign_id,order_id,int(time.time())))
    def notify(self, address, campaign_id, kind, title, body):
        with db() as c: c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),address,campaign_id,kind,title,body,int(time.time())))
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query); me = self.user()
        if u.path == '/health': return self.send_json(200, {'ok':True,'funds':'stellar-contract','private_data':'off-chain-encrypted'})
        if not me: return self.send_json(401, {'error':'login required'})
        with db() as c:
            if u.path == '/campaigns':
                rows=[dict(r) for r in c.execute('select * from campaigns order by campaign_id')]
                return self.send_json(200, {'campaigns':rows})
            if u.path == '/notifications':
                rows=[dict(r) for r in c.execute('select * from notifications where address=? order by created_at desc',(me,))]
                return self.send_json(200, {'notifications':rows})
            if u.path == '/owner/summary':
                if not self.has_role(me,'owner'): return self.send_json(403, {'error':'owner role required'})
                return self.send_json(200, {'campaigns':c.execute('select count(*) n from campaigns').fetchone()['n'],'orders':c.execute('select count(*) n from orders').fetchone()['n'],'tickets_open':c.execute("select count(*) n from tickets where status='open'").fetchone()['n']})
            if u.path in ('/survey','/tracking'):
                oid=q.get('order_id',[''])[0]
                order=c.execute('select * from orders where id=?',(oid,)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select * from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                allowed = me in (order['buyer'], camp['seller'], camp['supplier'])
                if not allowed: return self.send_json(403, {'error':'private order data is buyer/seller/supplier only'})
                table='surveys' if u.path=='/survey' else 'tracking'
                r=c.execute(f'select * from {table} where order_id=?',(oid,)).fetchone()
                if not r: return self.send_json(404, {'error':'not found'})
                plain=dec(r['ciphertext'],r['nonce'],r['wrapped_key'],r['wrap_nonce']).decode()
                self.audit(me,'reader',u.path[1:]+'_read',order['campaign_id'],oid)
                return self.send_json(200, {'order_id':oid,'data':json.loads(plain) if u.path=='/survey' else plain,'carrier':r['carrier'] if u.path=='/tracking' else None})
            if u.path == '/tickets':
                if self.has_role(me,'support'):
                    rows=[dict(r) for r in c.execute('select * from tickets order by created_at desc')]
                else:
                    rows=[dict(r) for r in c.execute('select * from tickets where opener=? order by created_at desc',(me,))]
                return self.send_json(200, {'tickets':rows})
        return self.send_json(404, {'error':'not found'})
    def do_POST(self):
        u=urlparse(self.path); data=self.body()
        if u.path == '/auth/challenge':
            address=data.get('address','')
            try: Keypair.from_public_key(address)
            except Exception: return self.send_json(400, {'error':'invalid Stellar address'})
            nonce=secrets.token_hex(16)
            with db() as c:
                c.execute('insert or ignore into users values(?,?)',(address,int(time.time())))
                c.execute('insert or replace into challenges values(?,?,?)',(address,nonce,int(time.time())+300))
            return self.send_json(200, {'message':f'Vavia login {nonce}'})
        if u.path == '/auth/login':
            address=data.get('address',''); sig=base64.b64decode(data.get('signature',''))
            with db() as c: ch=c.execute('select * from challenges where address=? and expires>?',(address,int(time.time()))).fetchone()
            if not ch: return self.send_json(401, {'error':'challenge expired'})
            try: Keypair.from_public_key(address).verify(f"Vavia login {ch['nonce']}".encode(), sig)
            except Exception: return self.send_json(401, {'error':'bad signature'})
            token=secrets.token_urlsafe(32)
            with db() as c:
                c.execute('delete from challenges where address=?',(address,))
                c.execute('insert into sessions values(?,?,?)',(token,address,int(time.time())+86400))
            return self.send_json(200, {'token':token,'address':address})
        me=self.user()
        if not me: return self.send_json(401, {'error':'login required'})
        with db() as c:
            if u.path == '/campaigns':
                if not self.has_role(me,'seller',data['campaign_id']): return self.send_json(403, {'error':'seller role required for this campaign'})
                c.execute('insert or replace into campaigns values(?,?,?,?,?,?,?,?)',(data['campaign_id'],me,data.get('supplier'),data['arbiter'],data['title'],data.get('description',''),data.get('image_url'),data['terms_hash']))
                return self.send_json(201, {'campaign_id':data['campaign_id']})
            if u.path == '/orders':
                if not self.has_role(me,'buyer',data['campaign_id']): return self.send_json(403, {'error':'buyer role required'})
                oid=secrets.token_hex(8); receipt='VV-'+secrets.token_hex(4).upper()
                c.execute('insert into orders values(?,?,?,?,?,?,?)',(oid,data['campaign_id'],me,data['variant_id'],data['qty'],data['amount_stroops'],receipt))
                camp=c.execute('select seller from campaigns where campaign_id=?',(data['campaign_id'],)).fetchone()
                if camp: c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),camp['seller'],data['campaign_id'],'campaign_funded','New order',receipt,int(time.time())))
                return self.send_json(201, {'order_id':oid,'receipt':receipt})
            if u.path == '/survey':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                if not order or order['buyer']!=me: return self.send_json(403, {'error':'only the buyer can submit this survey'})
                plain=json.dumps(data['survey'],sort_keys=True).encode(); ct,n,wk,wn=enc(plain)
                c.execute('insert or replace into surveys values(?,?,?,?,?,?,?)',(data['order_id'],ct,n,wk,wn,hashlib.sha256(plain).hexdigest(),int(time.time())+90*86400))
                return self.send_json(201, {'stored':'encrypted'})
            if u.path == '/tracking':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                camp=c.execute('select * from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone() if order else None
                if not order or me not in (camp['seller'],camp['supplier']): return self.send_json(403, {'error':'seller or supplier only'})
                if data.get('tracking_url') and not data['tracking_url'].startswith('https://'): return self.send_json(400, {'error':'tracking_url must be https'})
                ct,n,wk,wn=enc(data['tracking_number'].encode())
                salt=secrets.token_hex(16); shipment_hash=hashlib.sha256(f"{salt}:{data['carrier']}:{data['tracking_number']}".encode()).hexdigest()
                c.execute('insert or replace into tracking values(?,?,?,?,?,?,?,?)',(data['order_id'],data['carrier'],ct,n,wk,wn,data.get('tracking_url'),shipment_hash))
                c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),order['buyer'],order['campaign_id'],'shipped','Your order shipped',data['carrier'],int(time.time())))
                return self.send_json(201, {'shipment_hash':shipment_hash})
            if u.path == '/tickets':
                tid=secrets.token_hex(8)
                c.execute('insert into tickets values(?,?,?,?,?,?,null,?)',(tid,me,data.get('campaign_id'),data.get('order_id'),data['subject'],'open',int(time.time())))
                c.execute('insert into ticket_messages values(?,?,?,?,?,?)',(secrets.token_hex(8),tid,me,'buyer',data['message'],int(time.time())))
                return self.send_json(201, {'ticket_id':tid,'status':'open'})
            if u.path == '/tickets/reply':
                t=c.execute('select * from tickets where id=?',(data['ticket_id'],)).fetchone()
                if not t: return self.send_json(404, {'error':'ticket not found'})
                role='support' if self.has_role(me,'support') else 'buyer'
                if role!='support' and t['opener']!=me: return self.send_json(403, {'error':'ticket is private'})
                c.execute('insert into ticket_messages values(?,?,?,?,?,?)',(secrets.token_hex(8),data['ticket_id'],me,role,data['message'],int(time.time())))
                if role=='support': c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),t['opener'],t['campaign_id'],'support_reply','Support replied',data['message'][:120],int(time.time())))
                return self.send_json(201, {'ok':True})
            if u.path == '/arbiter/evidence':
                if not self.has_role(me,'arbiter',data['campaign_id']): return self.send_json(403, {'error':'arbiter role required for this campaign'})
                rows=[dict(r) for r in c.execute('select id,buyer,variant_id,qty,amount_stroops,receipt from orders where campaign_id=?',(data['campaign_id'],))]
                return self.send_json(200, {'orders':rows,'private_survey_included':False})
        return self.send_json(404, {'error':'not found'})

if __name__=='__main__':
    init(); ThreadingHTTPServer(('127.0.0.1',int(os.environ.get('PORT','8787'))),Api).serve_forever()
