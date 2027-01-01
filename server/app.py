"""Vavia off-chain API. Funds stay in the Stellar contract.

Auth: wallet signs a one-time challenge. Private survey/tracking data is
AES-GCM encrypted with a per-order key wrapped by VAVIA_DATA_KEY (32 bytes hex).
Production must put the wrapping key in KMS and run behind HTTPS.
"""
import os as _os
if __name__ == '__main__' and _os.environ.get('VAVIA_ENABLE_LEGACY_BACKEND') != '1':
    raise SystemExit('Legacy Vavia backend disabled; deploy supabase/functions/vavia-api instead.')
import base64, hashlib, hmac, json, os, secrets, sqlite3, time, urllib.parse, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode
from Crypto.Cipher import AES
from stellar_sdk import Keypair

ROLES = {'buyer','seller','supplier','arbiter','owner','support','agent'}
DB = os.environ.get('VAVIA_DB', 'vavia.db')
MASTER = bytes.fromhex(os.environ.get('VAVIA_DATA_KEY', '00'*32))
CORS_ORIGINS = {x.strip() for x in os.environ.get('VAVIA_CORS_ORIGINS', 'https://hoce66.github.io,http://127.0.0.1:5173,http://localhost:5173').split(',') if x.strip()}
if len(MASTER) != 32: raise SystemExit('VAVIA_DATA_KEY must be 32 bytes hex')
OAUTH = {
 'google': {'authorize':'https://accounts.google.com/o/oauth2/v2/auth','token':'https://oauth2.googleapis.com/token','profile':'https://openidconnect.googleapis.com/v1/userinfo','scope':'openid email profile'},
 'x': {'authorize':'https://twitter.com/i/oauth2/authorize','token':'https://api.twitter.com/2/oauth2/token','profile':'https://api.twitter.com/2/users/me','scope':'tweet.read users.read'},
 'discord': {'authorize':'https://discord.com/oauth2/authorize','token':'https://discord.com/api/oauth2/token','profile':'https://discord.com/api/users/@me','scope':'identify email'},
}
def oauth_config(provider):
    prefix='VAVIA_'+provider.upper()+'_'
    return {'client_id':os.environ.get(prefix+'CLIENT_ID',''),'client_secret':os.environ.get(prefix+'CLIENT_SECRET',''),
            'redirect_uri':os.environ.get(prefix+'REDIRECT_URI','')}
def oauth_configured(provider):
    c=oauth_config(provider); return bool(c['client_id'] and c['client_secret'] and c['redirect_uri'])
def http_json(url, data=None, headers=None):
    req=urllib.request.Request(url,data=urllib.parse.urlencode(data).encode() if data else None,
      headers={'Accept':'application/json',**(headers or {})},method='POST' if data else 'GET')
    with urllib.request.urlopen(req,timeout=15) as r: return json.loads(r.read())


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
        create table if not exists disputes(order_id text primary key, campaign_id int, opened_by text, status text, opened_at int, resolved_at int, resolution_hash text);
        create table if not exists aggregate_proofs(campaign_id int primary key, buyers int, units int, volume_stroops int, tx_hashes_json text, completed_at int, aggregate_hash text);
        create table if not exists identities(provider text, provider_user_id text, address text, handle text, display_name text, avatar_url text, linked_at int, primary key(provider,provider_user_id), unique(provider,address));
        create table if not exists oauth_states(state text primary key, provider text, address text, verifier text, return_to text, expires int);
        ''')
        cols={r[1] for r in c.execute('pragma table_info(campaigns)')}
        extra={
          'soft_units':'int','soft_funds_stroops':'int','hard_units':'int','hard_funds_stroops':'int',
          'deadline':'int','ships_by':'text','phase':'text','variants_json':'text',
          'fee_paid_stroops':'int','production_paid_stroops':'int','final_paid_stroops':'int','refunded_stroops':'int','review_days':'int','official_link_url':'text','official_link_status':'text','official_link_checked_at':'int'
        }
        for name,typ in extra.items():
            if name not in cols: c.execute(f'alter table campaigns add column {name} {typ}')
        for table,extra_cols in {
          'users':{'encryption_public_key':'text','encryption_fingerprint':'text'},
          'orders':{'received_at':'int','dispute_deadline':'int'},
          'surveys':{'mode':'text','pickup_hash':'text','seller_key_fingerprint':'text','ephemeral_public_key':'text'}
        }.items():
            have={r[1] for r in c.execute(f'pragma table_info({table})')}
            for name,typ in extra_cols.items():
                if name not in have: c.execute(f'alter table {table} add column {name} {typ}')

def purge_expired_private(c, now=None):
    now = int(time.time()) if now is None else now
    # Delete only after receipt and the dispute window, or after dispute resolution.
    rows=c.execute('''select o.id from orders o left join disputes d on d.order_id=o.id
      where o.received_at is not null and o.dispute_deadline is not null and o.dispute_deadline<=?
      and (d.order_id is null or d.status='resolved')''',(now,)).fetchall()
    for r in rows:
        c.execute('delete from surveys where order_id=?',(r['id'],))
        c.execute('delete from tracking where order_id=?',(r['id'],))
    c.execute("delete from surveys where delete_after is not null and delete_after<=? and order_id not in (select order_id from disputes where status='open')",(now,))
    return len(rows)

def campaign_public(c,row):
    agg=c.execute('select coalesce(sum(qty),0) units,count(distinct buyer) buyers,coalesce(sum(amount_stroops),0) raised from orders where campaign_id=?',(row['campaign_id'],)).fetchone()
    try: variants=json.loads(row['variants_json'] or '[]')
    except Exception: variants=[]
    identities=[dict(r) for r in c.execute('select provider,handle,display_name,avatar_url,linked_at from identities where address=? order by provider',(row['seller'],))]
    return {
      'campaign_id':row['campaign_id'],'seller':row['seller'],'supplier':row['supplier'],'arbiter':row['arbiter'],
      'title':row['title'],'description':row['description'],'image_url':row['image_url'],'terms_hash':row['terms_hash'],
      'soft_units':row['soft_units'],'soft_funds_stroops':row['soft_funds_stroops'],'hard_units':row['hard_units'],
      'hard_funds_stroops':row['hard_funds_stroops'],'deadline':row['deadline'],'ships_by':row['ships_by'],
      'phase':row['phase'] or 'open','variants':variants,'units':agg['units'],'buyers':agg['buyers'],
      'raised_stroops':agg['raised'],'fee_paid_stroops':row['fee_paid_stroops'] or 0,
      'production_paid_stroops':row['production_paid_stroops'] or 0,'final_paid_stroops':row['final_paid_stroops'] or 0,
      'refunded_stroops':row['refunded_stroops'] or 0,'seller_identities':identities,'identity_verified':bool(identities),'official_link_url':row['official_link_url'],'official_link_status':row['official_link_status'] or 'not_submitted','official_link_checked_at':row['official_link_checked_at'],'source':'backend-database'
    }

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
    def cors(self):
        origin=self.headers.get('Origin','')
        if origin in CORS_ORIGINS:
            self.send_header('Access-Control-Allow-Origin',origin)
            self.send_header('Vary','Origin')
            self.send_header('Access-Control-Allow-Headers','Authorization, Content-Type')
            self.send_header('Access-Control-Allow-Methods','GET, POST, OPTIONS')
    def do_OPTIONS(self):
        self.send_response(204); self.cors(); self.send_header('Content-Length','0'); self.end_headers()
    def send_json(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.cors()
        self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
    def redirect(self, url):
        self.send_response(302); self.cors(); self.send_header('Location',url); self.send_header('Content-Length','0'); self.end_headers()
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
        with db() as _c: purge_expired_private(_c)
        if u.path == '/auth/providers':
            return self.send_json(200, {'freighter':{'configured':True,'purpose':'wallet account and all fund actions'},
              'social':{name:{'configured':oauth_configured(name),'purpose':'identity, reputation, notifications, and support only; never fund authority'} for name in OAUTH},
              'wallet_required_for_funds':True,'oauth_credentials':'hosted backend environment only'})
        if u.path.startswith('/auth/oauth/') and u.path.endswith('/callback'):
            provider=u.path.split('/')[3]
            if provider not in OAUTH: return self.send_json(404, {'error':'unknown provider'})
            if not oauth_configured(provider): return self.send_json(501, {'error':f'{provider} OAuth is not configured on the hosted backend yet','wallet_required_for_funds':True})
            state=q.get('state',[''])[0]; code=q.get('code',[''])[0]
            with db() as c:
                row=c.execute('select * from oauth_states where state=? and provider=? and expires>?',(state,provider,int(time.time()))).fetchone()
                if row: c.execute('delete from oauth_states where state=?',(state,))
            if not row or not code: return self.send_json(400, {'error':'invalid or expired OAuth state'})
            cfg=oauth_config(provider)
            form={'grant_type':'authorization_code','code':code,'redirect_uri':cfg['redirect_uri'],'client_id':cfg['client_id'],'client_secret':cfg['client_secret']}
            if provider=='x': form['code_verifier']=row['verifier']
            try:
                token=http_json(OAUTH[provider]['token'],form,{'Content-Type':'application/x-www-form-urlencoded'})
                profile=http_json(OAUTH[provider]['profile'],headers={'Authorization':'Bearer '+token['access_token']})
            except Exception: return self.send_json(502, {'error':f'{provider} OAuth exchange failed'})
            data=profile.get('data',profile)
            pid=str(data.get('sub') or data.get('id') or '')
            if not pid: return self.send_json(502, {'error':f'{provider} profile had no user id'})
            handle=data.get('username') or data.get('preferred_username') or data.get('email') or ''
            name=data.get('name') or data.get('global_name') or handle
            avatar=data.get('picture') or (f"https://cdn.discordapp.com/avatars/{pid}/{data['avatar']}.png" if provider=='discord' and data.get('avatar') else '')
            with db() as c:
                c.execute('insert or replace into identities values(?,?,?,?,?,?,?)',(provider,pid,row['address'],handle,name,avatar,int(time.time())))
            self.audit(row['address'],'identity',f'{provider}_linked')
            return_to=row['return_to'] if urlparse(row['return_to']).scheme+'://'+urlparse(row['return_to']).netloc in CORS_ORIGINS else 'https://hoce66.github.io/vavia/'
            sep='&' if '?' in return_to else '?'
            return self.redirect(return_to+sep+urlencode({'identity_linked':provider}))
        if u.path == '/health': return self.send_json(200, {'ok':True,'funds':'stellar-contract','private_data':'off-chain-encrypted','data_source':'backend-database'})
        if u.path == '/public/featured':
            with db() as c:
                row=c.execute('select * from campaigns order by campaign_id desc limit 1').fetchone()
                return self.send_json(200, {'campaign':campaign_public(c,row) if row else None,'data_source':'backend-database'})
        if u.path == '/public/campaigns':
            with db() as c:
                rows=[campaign_public(c,r) for r in c.execute('select * from campaigns order by campaign_id')]
                return self.send_json(200, {'campaigns':rows,'data_source':'backend-database'})
        if u.path.startswith('/public/campaigns/') and u.path.endswith('/seller-key'):
            try: cid=int(u.path.split('/')[3])
            except Exception: return self.send_json(400, {'error':'invalid campaign id'})
            with db() as c:
                camp=c.execute('select seller from campaigns where campaign_id=?',(cid,)).fetchone()
                if not camp: return self.send_json(404, {'error':'campaign not found'})
                seller=c.execute('select encryption_public_key,encryption_fingerprint from users where address=?',(camp['seller'],)).fetchone()
                if not seller or not seller['encryption_public_key']:
                    return self.send_json(409, {'error':'seller has not registered an encryption key yet'})
                return self.send_json(200, {'seller':camp['seller'],'public_key':seller['encryption_public_key'],'fingerprint':seller['encryption_fingerprint'],'algorithm':'x25519-hkdf-sha256-aes-256-gcm'})
        if u.path.startswith('/public/aggregate/'):
            try: cid=int(u.path.split('/')[3])
            except Exception: return self.send_json(400, {'error':'invalid campaign id'})
            with db() as c:
                r=c.execute('select * from aggregate_proofs where campaign_id=?',(cid,)).fetchone()
                if not r: return self.send_json(404, {'error':'aggregate proof not found'})
                return self.send_json(200, {'campaign_id':r['campaign_id'],'buyers':r['buyers'],'units':r['units'],'volume_stroops':r['volume_stroops'],'tx_hashes':json.loads(r['tx_hashes_json']),'completed_at':r['completed_at'],'aggregate_hash':r['aggregate_hash'],'personal_data_included':False})
        if not me: return self.send_json(401, {'error':'login required'})
        with db() as c:
            if u.path == '/campaigns':
                rows=[campaign_public(c,r) for r in c.execute('select * from campaigns order by campaign_id')]
                return self.send_json(200, {'campaigns':rows,'data_source':'backend-database'})
            if u.path == '/me/orders':
                rows=[dict(r) for r in c.execute('select o.*,c.title from orders o join campaigns c on c.campaign_id=o.campaign_id where o.buyer=? order by o.rowid desc',(me,))]
                return self.send_json(200, {'orders':rows,'data_source':'backend-database'})
            if u.path == '/me/roles':
                rows=[dict(r) for r in c.execute('select role,campaign_id from memberships where address=? order by role,campaign_id',(me,))]
                return self.send_json(200, {'address':me,'roles':rows})
            if u.path == '/me/identities':
                rows=[dict(r) for r in c.execute('select provider,handle,display_name,avatar_url,linked_at from identities where address=? order by provider',(me,))]
                return self.send_json(200, {'address':me,'identities':rows,'wallet_required_for_funds':True})
            if u.path == '/owner/campaigns':
                if not self.has_role(me,'owner'): return self.send_json(403, {'error':'owner role required'})
                rows=[campaign_public(c,r) for r in c.execute('select * from campaigns order by campaign_id')]
                return self.send_json(200, {'campaigns':rows,'private_data_included':False})
            if u.path == '/notifications':
                rows=[dict(r) for r in c.execute('select * from notifications where address=? order by created_at desc',(me,))]
                return self.send_json(200, {'notifications':rows})
            if u.path == '/owner/summary':
                if not self.has_role(me,'owner'): return self.send_json(403, {'error':'owner role required'})
                return self.send_json(200, {'campaigns':c.execute('select count(*) n from campaigns').fetchone()['n'],'orders':c.execute('select count(*) n from orders').fetchone()['n'],'tickets_open':c.execute("select count(*) n from tickets where status='open'").fetchone()['n']})
            if u.path == '/survey':
                oid=q.get('order_id',[''])[0]
                order=c.execute('select * from orders where id=?',(oid,)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select * from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                if me != camp['seller']:
                    return self.send_json(403, {'error':'encrypted survey is seller-only; owner, support, supplier, arbiter, agent, and buyer cannot read it from the server'})
                r=c.execute('select * from surveys where order_id=?',(oid,)).fetchone()
                if not r: return self.send_json(404, {'error':'not found or already deleted'})
                self.audit(me,'seller','survey_ciphertext_read',order['campaign_id'],oid)
                return self.send_json(200, {'order_id':oid,'encrypted':json.loads(r['ciphertext'].decode()),'mode':r['mode'],'server_can_decrypt':False})
            if u.path == '/tracking':
                oid=q.get('order_id',[''])[0]
                order=c.execute('select * from orders where id=?',(oid,)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select * from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                if me not in (order['buyer'], camp['seller']):
                    return self.send_json(403, {'error':'tracking is buyer and seller only'})
                r=c.execute('select * from tracking where order_id=?',(oid,)).fetchone()
                if not r: return self.send_json(404, {'error':'not found or already deleted'})
                plain=dec(r['ciphertext'],r['nonce'],r['wrapped_key'],r['wrap_nonce']).decode()
                self.audit(me,'reader','tracking_read',order['campaign_id'],oid)
                return self.send_json(200, {'order_id':oid,'data':plain,'carrier':r['carrier'],'tracking_url':r['tracking_url']})
            if u.path == '/tickets':
                if self.has_role(me,'support'):
                    rows=[dict(r) for r in c.execute('select * from tickets order by created_at desc')]
                else:
                    rows=[dict(r) for r in c.execute('select * from tickets where opener=? order by created_at desc',(me,))]
                return self.send_json(200, {'tickets':rows})
        return self.send_json(404, {'error':'not found'})
    def do_POST(self):
        u=urlparse(self.path); data=self.body()
        with db() as _c: purge_expired_private(_c)
        if u.path == '/auth/challenge':
            address=data.get('address','')
            try: Keypair.from_public_key(address)
            except Exception: return self.send_json(400, {'error':'invalid Stellar address'})
            nonce=secrets.token_hex(16)
            with db() as c:
                c.execute('insert or ignore into users(address,created_at) values(?,?)',(address,int(time.time())))
                c.execute('insert or replace into challenges values(?,?,?)',(address,nonce,int(time.time())+300))
            return self.send_json(200, {'message':f'Vavia login {nonce}'})
        if u.path == '/auth/login':
            address=data.get('address',''); raw_sig=str(data.get('signature',''))
            try: sig=bytes.fromhex(raw_sig.removeprefix('0x')) if len(raw_sig.removeprefix('0x'))==128 else base64.b64decode(raw_sig)
            except Exception: return self.send_json(401, {'error':'bad signature encoding'})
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
        if u.path.startswith('/auth/oauth/') and u.path.endswith('/link-start'):
            provider=u.path.split('/')[3]
            if provider not in OAUTH: return self.send_json(404, {'error':'unknown provider'})
            if not me: return self.send_json(401, {'error':'connect and sign in with Freighter first; social identity links to your wallet and never controls funds'})
            if not oauth_configured(provider):
                return self.send_json(501, {'error':f'{provider} OAuth needs hosted backend credentials before it can open','configured':False,'wallet_required_for_funds':True})
            cfg=oauth_config(provider); state=secrets.token_urlsafe(32); verifier=secrets.token_urlsafe(48)
            return_to=str(data.get('return_to') or 'https://hoce66.github.io/vavia/')
            if urlparse(return_to).scheme+'://'+urlparse(return_to).netloc not in CORS_ORIGINS:
                return self.send_json(400, {'error':'return_to origin is not allowed'})
            with db() as c: c.execute('insert into oauth_states values(?,?,?,?,?,?)',(state,provider,me,verifier,return_to,int(time.time())+600))
            params={'response_type':'code','client_id':cfg['client_id'],'redirect_uri':cfg['redirect_uri'],'scope':OAUTH[provider]['scope'],'state':state}
            if provider=='x':
                params['code_challenge']=base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
                params['code_challenge_method']='S256'
            return self.send_json(200, {'provider':provider,'authorize_url':OAUTH[provider]['authorize']+'?'+urlencode(params),'purpose':'identity, reputation, notifications, and support only'})
        if u.path.startswith('/public/campaigns/') and u.path.endswith('/seller-key'):
            try: cid=int(u.path.split('/')[3])
            except Exception: return self.send_json(400, {'error':'invalid campaign id'})
            with db() as c:
                camp=c.execute('select seller from campaigns where campaign_id=?',(cid,)).fetchone()
                if not camp: return self.send_json(404, {'error':'campaign not found'})
                seller=c.execute('select encryption_public_key,encryption_fingerprint from users where address=?',(camp['seller'],)).fetchone()
                if not seller or not seller['encryption_public_key']:
                    return self.send_json(409, {'error':'seller has not registered an encryption key yet'})
                return self.send_json(200, {'seller':camp['seller'],'public_key':seller['encryption_public_key'],'fingerprint':seller['encryption_fingerprint'],'algorithm':'x25519-hkdf-sha256-aes-256-gcm'})
        if not me: return self.send_json(401, {'error':'login required'})
        with db() as c:
            if u.path == '/me/encryption-key':
                pub=data.get('public_key',''); fp=data.get('fingerprint','')
                try:
                    if len(base64.b64decode(pub)) != 32 or len(fp) != 32: raise ValueError()
                except Exception: return self.send_json(400, {'error':'invalid X25519 public key'})
                c.execute('insert or ignore into users(address,created_at) values(?,?)',(me,int(time.time())))
                c.execute('update users set encryption_public_key=?,encryption_fingerprint=? where address=?',(pub,fp,me))
                return self.send_json(201, {'registered':True,'fingerprint':fp,'private_key_stored':False})
            if u.path == '/campaigns':
                existing=c.execute('select seller from campaigns where campaign_id=?',(data['campaign_id'],)).fetchone()
                if existing and existing['seller']!=me: return self.send_json(403, {'error':'campaign belongs to another seller'})
                for addr in [data.get('supplier'),data['arbiter']]:
                    if addr:
                        try: Keypair.from_public_key(addr)
                        except Exception: return self.send_json(400, {'error':'invalid Stellar address'})
                c.execute('''insert or replace into campaigns(campaign_id,seller,supplier,arbiter,title,description,image_url,terms_hash,soft_units,soft_funds_stroops,hard_units,hard_funds_stroops,deadline,ships_by,phase,variants_json,fee_paid_stroops,production_paid_stroops,final_paid_stroops,refunded_stroops,review_days,official_link_url,official_link_status,official_link_checked_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',
                  (data['campaign_id'],me,data.get('supplier'),data['arbiter'],data['title'],data.get('description',''),data.get('image_url'),data['terms_hash'],data.get('soft_units'),data.get('soft_funds_stroops'),data.get('hard_units'),data.get('hard_funds_stroops'),data.get('deadline'),data.get('ships_by'),data.get('phase','open'),json.dumps(data.get('variants',[])),data.get('fee_paid_stroops',0),data.get('production_paid_stroops',0),data.get('final_paid_stroops',0),data.get('refunded_stroops',0),data.get('review_days',7),data.get('official_link_url'),('pending' if data.get('official_link_url') else 'not_submitted'),None))
                for addr,role in [(me,'seller'),(data.get('supplier'),'supplier'),(data['arbiter'],'arbiter')]:
                    if addr: c.execute('insert or ignore into memberships values(?,?,?)',(addr,role,data['campaign_id']))
                return self.send_json(201, {'campaign_id':data['campaign_id'],'source':'backend-database'})
            if u.path == '/orders':
                if not c.execute('select 1 from campaigns where campaign_id=?',(data['campaign_id'],)).fetchone(): return self.send_json(404, {'error':'campaign not found'})
                c.execute('insert or ignore into memberships values(?,?,?)',(me,'buyer',data['campaign_id']))
                oid=secrets.token_hex(8); receipt='VV-'+secrets.token_hex(4).upper()
                c.execute('insert into orders(id,campaign_id,buyer,variant_id,qty,amount_stroops,receipt) values(?,?,?,?,?,?,?)',(oid,data['campaign_id'],me,data['variant_id'],data['qty'],data['amount_stroops'],receipt))
                camp=c.execute('select seller from campaigns where campaign_id=?',(data['campaign_id'],)).fetchone()
                if camp: c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),camp['seller'],data['campaign_id'],'campaign_funded','New order',receipt,int(time.time())))
                return self.send_json(201, {'order_id':oid,'receipt':receipt})
            if u.path == '/survey':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                if not order or order['buyer']!=me: return self.send_json(403, {'error':'only the buyer can submit this survey'})
                encrypted=data.get('encrypted')
                if not isinstance(encrypted,dict) or 'survey' in data:
                    return self.send_json(400, {'error':'plaintext survey rejected; encrypt in the buyer browser for the seller first'})
                required={'version','algorithm','ephemeral_public_key','nonce','ciphertext','seller_key_fingerprint','mode'}
                if not required.issubset(encrypted) or encrypted.get('algorithm')!='x25519-hkdf-sha256-aes-256-gcm':
                    return self.send_json(400, {'error':'invalid encrypted survey envelope'})
                if encrypted.get('mode') not in ('delivery','pickup'):
                    return self.send_json(400, {'error':'mode must be delivery or pickup'})
                if encrypted.get('mode')=='pickup' and not encrypted.get('pickup_hash'):
                    return self.send_json(400, {'error':'pickup_hash required'})
                camp=c.execute('select seller from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                seller=c.execute('select encryption_fingerprint from users where address=?',(camp['seller'],)).fetchone()
                if not seller or seller['encryption_fingerprint'] != encrypted['seller_key_fingerprint']:
                    return self.send_json(409, {'error':'survey was not encrypted for the current seller key'})
                blob=json.dumps(encrypted,sort_keys=True).encode()
                c.execute('insert or replace into surveys(order_id,ciphertext,nonce,wrapped_key,wrap_nonce,survey_hash,delete_after,mode,pickup_hash,seller_key_fingerprint,ephemeral_public_key) values(?,?,?,?,?,?,?,?,?,?,?)',
                  (data['order_id'],blob,b'',b'',b'',hashlib.sha256(blob).hexdigest(),int(time.time())+180*86400,encrypted['mode'],encrypted.get('pickup_hash'),encrypted['seller_key_fingerprint'],encrypted['ephemeral_public_key']))
                return self.send_json(201, {'stored':'ciphertext-only','server_can_decrypt':False,'readable_by':'seller-browser-only'})
            if u.path == '/pickup/verify':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select seller from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                if me != camp['seller']: return self.send_json(403, {'error':'seller only'})
                r=c.execute('select pickup_hash,mode from surveys where order_id=?',(data['order_id'],)).fetchone()
                if not r or r['mode']!='pickup': return self.send_json(404, {'error':'pickup survey not found'})
                context=f"vavia-order:{data['order_id']}:campaign:{order['campaign_id']}"
                digest=hashlib.sha256(f"{context}:{data.get('pickup_code','')}".encode()).hexdigest()
                if not hmac.compare_digest(digest,r['pickup_hash'] or ''): return self.send_json(403, {'error':'pickup code does not match'})
                camp2=c.execute('select review_days from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                now=int(time.time()); deadline=now+int(camp2['review_days'] or 7)*86400
                c.execute('update orders set received_at=?,dispute_deadline=? where id=?',(now,deadline,data['order_id']))
                c.execute('update surveys set delete_after=? where order_id=?',(deadline,data['order_id']))
                return self.send_json(200, {'pickup_verified':True,'private_data_deleted':False,'delete_after_dispute_deadline':deadline})
            if u.path == '/orders/received':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select seller from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                if me not in (order['buyer'],camp['seller']): return self.send_json(403, {'error':'buyer or seller only'})
                camp2=c.execute('select review_days from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                now=int(time.time()); deadline=now+int(camp2['review_days'] or 7)*86400
                c.execute('update orders set received_at=?,dispute_deadline=? where id=?',(now,deadline,data['order_id']))
                c.execute('update surveys set delete_after=? where order_id=?',(deadline,data['order_id']))
                return self.send_json(200, {'received':True,'private_data_deleted':False,'delete_after_dispute_deadline':deadline})
            if u.path == '/tracking':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                camp=c.execute('select * from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone() if order else None
                if not order or me != camp['seller']: return self.send_json(403, {'error':'seller only'})
                if data.get('tracking_url') and not data['tracking_url'].startswith('https://'): return self.send_json(400, {'error':'tracking_url must be https'})
                ct,n,wk,wn=enc(data['tracking_number'].encode())
                salt=secrets.token_hex(16); shipment_hash=hashlib.sha256(f"{salt}:{data['carrier']}:{data['tracking_number']}".encode()).hexdigest()
                c.execute('insert or replace into tracking values(?,?,?,?,?,?,?,?)',(data['order_id'],data['carrier'],ct,n,wk,wn,data.get('tracking_url'),shipment_hash))
                c.execute('insert into notifications values(?,?,?,?,?,?,null,?)',(secrets.token_hex(8),order['buyer'],order['campaign_id'],'shipped','Your order shipped',data['carrier'],int(time.time())))
                return self.send_json(201, {'shipment_hash':shipment_hash})
            if u.path == '/disputes':
                order=c.execute('select * from orders where id=?',(data['order_id'],)).fetchone()
                if not order: return self.send_json(404, {'error':'order not found'})
                camp=c.execute('select seller from campaigns where campaign_id=?',(order['campaign_id'],)).fetchone()
                if me not in (order['buyer'],camp['seller']): return self.send_json(403, {'error':'buyer or seller only'})
                if order['dispute_deadline'] and int(time.time())>order['dispute_deadline']:
                    return self.send_json(409, {'error':'dispute window has ended'})
                c.execute('insert or replace into disputes values(?,?,?,?,?,null,null)',(data['order_id'],order['campaign_id'],me,'open',int(time.time())))
                return self.send_json(201, {'dispute':'open','private_data_retained_until_resolution':True})
            if u.path == '/disputes/resolve':
                d=c.execute('select * from disputes where order_id=?',(data['order_id'],)).fetchone()
                if not d: return self.send_json(404, {'error':'dispute not found'})
                if not self.has_role(me,'arbiter',d['campaign_id']): return self.send_json(403, {'error':'arbiter only'})
                c.execute("update disputes set status='resolved',resolved_at=?,resolution_hash=? where order_id=?",(int(time.time()),data.get('tx_hash'),data['order_id']))
                c.execute('delete from surveys where order_id=?',(data['order_id'],))
                c.execute('delete from tracking where order_id=?',(data['order_id'],))
                return self.send_json(200, {'dispute':'resolved','private_data_deleted':True})
            if u.path == '/campaigns/complete':
                camp=c.execute('select * from campaigns where campaign_id=?',(data['campaign_id'],)).fetchone()
                if not camp: return self.send_json(404, {'error':'campaign not found'})
                if me != camp['seller'] and not self.has_role(me,'owner'): return self.send_json(403, {'error':'seller or owner only'})
                hashes=data.get('tx_hashes',[])
                if not isinstance(hashes,list) or any(not isinstance(h,str) or len(h)!=64 or any(ch not in '0123456789abcdefABCDEF' for ch in h) for h in hashes):
                    return self.send_json(400, {'error':'tx_hashes must be 64 character hex hashes'})
                agg=c.execute('select count(distinct buyer) buyers,coalesce(sum(qty),0) units,coalesce(sum(amount_stroops),0) volume from orders where campaign_id=?',(data['campaign_id'],)).fetchone()
                now=int(time.time())
                payload={'campaign_id':data['campaign_id'],'buyers':agg['buyers'],'units':agg['units'],'volume_stroops':agg['volume'],'tx_hashes':hashes,'completed_at':now}
                digest=hashlib.sha256(json.dumps(payload,sort_keys=True).encode()).hexdigest()
                c.execute('insert or replace into aggregate_proofs values(?,?,?,?,?,?,?)',(data['campaign_id'],agg['buyers'],agg['units'],agg['volume'],json.dumps(hashes),now,digest))
                c.execute("update campaigns set phase='completed' where campaign_id=?",(data['campaign_id'],))
                purged=purge_expired_private(c,now)
                return self.send_json(201, {**payload,'aggregate_hash':digest,'personal_data_included':False,'expired_private_rows_purged':purged})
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
    # Local legacy tests only; the guard at the top fails hosted starts.
    init(); ThreadingHTTPServer((os.environ.get('HOST','127.0.0.1'),int(os.environ.get('PORT','8787'))),Api).serve_forever()
