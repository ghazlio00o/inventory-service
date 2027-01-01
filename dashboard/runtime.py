"""Runtime has no dependency on the command database or owner credentials."""
import os,sys,json,datetime as dt,hashlib,uuid,signal,threading,re,hmac
from ports import DB_HOST, CONTAINER, DB_PORT, BROKER, port
import psycopg
from confluent_kafka import Consumer,KafkaException
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer

def check(ok):
    if not ok: raise ValueError('invalid configuration or event')

def connect():
    cfg=json.loads(os.environ['READ_CONFIG'])
    check(cfg['db']=='inventory_dashboard_history' or re.fullmatch('inventory_dashboard_[a-f0-9]{12}(?:_rebuild)?',cfg['db']))
    db=psycopg.connect(host=DB_HOST,port=DB_PORT,dbname=cfg['db'],user=cfg['user'],
        password=cfg['password'],connect_timeout=3,options='-c statement_timeout=5000',autocommit=True)
    check(db.execute('select current_database(),current_user').fetchone()==(cfg['db'],cfg['user']))
    return db

def validate(a,key):
    i,v,p=a['aggregateId'],a['aggregateVersion'],a['payload']
    kind=a['eventType']
    check(kind in ('inventory.stock.created','inventory.stock.reserved','inventory.stock.released'))
    check(a['source']=='inventory-service' and type(a['schemaVersion']) is int and a['schemaVersion']==1)
    check(str(uuid.UUID(a['eventId']))==a['eventId'])
    q,r,b=p['quantity'],p['reservedQuantity'],p['availableQuantity']
    check(all(type(x) is int and 0<=x<=2147483647 for x in (i,v,p['productId'],q,r,b)))
    check(i==p['productId'] and i*v>0 and key==str(i).encode() and q-r==b)
    if kind!='inventory.stock.created':
        check(isinstance(p['orderId'],str) and 0<len(p['orderId'].strip())<=200 and p['orderId']==a['correlationId'])
    when=dt.datetime.fromisoformat(a['occurredAt'])
    check(when.tzinfo is not None and when.utcoffset()==dt.timedelta(0))
    return i,q,r,v,when

UPSERT="""insert into inventory_projection(product_id,quantity,reserved_quantity,aggregate_version,updated_at)
values(%s,%s,%s,%s,%s) on conflict(product_id) do update set quantity=excluded.quantity,
reserved_quantity=excluded.reserved_quantity,aggregate_version=excluded.aggregate_version,
updated_at=excluded.updated_at where not inventory_projection.is_deleted and
inventory_projection.aggregate_version<excluded.aggregate_version"""

def apply(db,a,key):
    row=validate(a,key)
    digest=hashlib.sha256(json.dumps(a,sort_keys=True).encode()).digest()
    with db.transaction():
        inserted=db.execute('insert into processed_events(event_id,aggregate_id,aggregate_version,fingerprint) values(%s,%s,%s,%s) on conflict(event_id) do nothing',
                            (a['eventId'],row[0],row[3],digest)).rowcount
        if not inserted:
            check(db.execute('select fingerprint from processed_events where event_id=%s',(a['eventId'],)).fetchone()==(digest,))
            return 'duplicate'
        return 'applied' if db.execute(UPSERT,row).rowcount else 'stale'

def consumer(group):
    suffix=json.loads(os.environ['READ_CONFIG'])['db'].removesuffix('_rebuild')[-12:]
    if json.loads(os.environ['READ_CONFIG'])['db']=='inventory_dashboard_history': check(group=='dashboard_history_v1')
    else: check(re.fullmatch('dashboard_'+suffix+'[a-z0-9_]*',group))
    return Consumer({'bootstrap.servers':BROKER,'group.id':group,'auto.offset.reset':'earliest',
        'enable.auto.commit':False,'enable.auto.offset.store':False,'isolation.level':'read_committed',
        'allow.auto.create.topics':False,'session.timeout.ms':10000,'log_level':0})

stop=threading.Event()
def run():
    group=os.environ['READ_GROUP']
    topic='inventory.events.v1.test.'+json.loads(os.environ['READ_CONFIG'])['db'].removesuffix('_rebuild')[-12:]
    if json.loads(os.environ['READ_CONFIG'])['db']=='inventory_dashboard_history':
        topic='inventory.events.v1.history'
    failures=0
    while not stop.is_set():
        c=consumer(group)
        try:
            c.subscribe([topic],on_assign=lambda _,ps:print('assigned',*[p.partition for p in ps],flush=True))
            with connect() as db:
                while not stop.is_set():
                    m=c.poll(.4)
                    if m is None: continue
                    if m.error(): raise KafkaException(m.error())
                    status=apply(db,json.loads(m.value()),m.key())
                    if os.getenv('LAB8_TEST_EXIT')=='after_commit': os._exit(73)
                    result=c.commit(message=m,asynchronous=False)
                    if any(x.error for x in result): raise RuntimeError()
                    failures=0
                    print(status,m.partition(),m.offset(),flush=True)
        except Exception as err:
            failures+=1
            print('unacknowledged',type(err).__name__,flush=True)
            if failures>=5: raise SystemExit(2)
        finally: c.close()
        stop.wait(min(8,2**failures))

def dashboard(limit):
    with connect() as db:
        rows=db.execute('select product_id,quantity,reserved_quantity,available_quantity,updated_at from inventory_projection where not is_deleted order by product_id').fetchall()
    stamp=max((r[4] for r in rows),default=None)
    return dict(totalProducts=len(rows),totalQuantity=sum(r[1] for r in rows),reservedQuantity=sum(r[2] for r in rows),
        availableQuantity=sum(r[3] for r in rows),outOfStockProducts=sum(r[3]==0 for r in rows),
        lowStockProducts=sum(0<r[3]<=limit for r in rows),lowStockThreshold=limit,
        lastUpdatedAt=stamp.astimezone(dt.timezone.utc).isoformat() if stamp else None,
        products=[dict(productId=i,quantity=q,reservedQuantity=r,availableQuantity=b) for i,q,r,b,_ in rows])

class API(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self,n,obj):
        data=json.dumps(obj).encode()
        self.send_response(n)
        self.send_header('Content-Type','application/json')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        if not hmac.compare_digest(self.headers.get('Authorization','').encode(),('Bearer '+os.environ['READ_TOKEN']).encode()):
            return self.reply(401,{'error':'unauthorized'})
        if self.path.split('?')[0]!='/api/dashboard/inventory': return self.reply(404,{'error':'not found'})
        if '?' in self.path: return self.reply(400,{'error':'unexpected parameters'})
        try: data=dashboard(self.server.limit)
        except Exception: return self.reply(503,{'error':'projection unavailable'})
        self.reply(200,data)
    def do_POST(self): self.reply(405,{'error':'read only'})
    do_DELETE=do_PUT=do_PATCH=do_POST

if __name__=='__main__':
    if sys.argv[1]=='consumer':
        for sig in (signal.SIGINT,signal.SIGTERM): signal.signal(sig,lambda *_:stop.set())
        run()
    else:
        check(len(os.environ['READ_TOKEN'])>=32)
        server=ThreadingHTTPServer(('0.0.0.0' if CONTAINER else '127.0.0.1',port('READ_PORT',58114)),API)
        server.limit=int(os.getenv('LOW_STOCK_THRESHOLD','10'))
        check(server.limit>=0)
        print(server.server_port,flush=True)
        for sig in (signal.SIGINT,signal.SIGTERM):
            signal.signal(sig,lambda *_:stop.set())
        with server:
            server.timeout=.25
            while not stop.is_set():
                server.handle_request()
