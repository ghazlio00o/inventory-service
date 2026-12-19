"""One-time setup only for a fresh inventorylab Compose project."""
import hashlib,json,os,secrets,sqlite3,subprocess as sp,sys,zipfile
from datetime import datetime
from pathlib import Path
import psycopg
from psycopg import sql
from confluent_kafka.admin import AdminClient,NewTopic
from ports import BROKER, DB_PORT, KAFKA_PORT
import re
project = os.getenv('COMPOSE_PROJECT_NAME', 'inventorylab')
if not re.fullmatch(r'inventorylab(?:_[a-z0-9]{6,24})?', project):
    raise ValueError('Invalid installation project')
def check(value):
    if not value: raise RuntimeError('Expected fresh inventorylab resources')
def inspect(service):
    key=sp.check_output(['docker','compose','ps','-q',service],text=True).strip()
    obj=json.loads(sp.check_output(['docker','inspect',key]))[0]
    check(obj['Config']['Labels']['com.docker.compose.project']==project and obj['Config']['Labels']['com.docker.compose.service']==service and obj['State']['Health']['Status']=='healthy')
    return obj
for service,volume,port in [('db','history',DB_PORT),('kafka','events',KAFKA_PORT)]:
    c=inspect(service)
    check(any(v.get('Name')==project+'_'+volume and v['Destination']==('/var/lib/postgresql/data' if service=='db' else '/var/lib/kafka/data') for v in c['Mounts']))
    check(list(c['HostConfig']['PortBindings'].values())==[[{'HostIp':'127.0.0.1','HostPort':str(port)}]])
rows=[]
if len(sys.argv)>1:
    with zipfile.ZipFile(sys.argv[1]) as z: raw=z.read('msoa_sqlite_databases/inventory/inventory.db')
    check(hashlib.sha256(raw).hexdigest()=='e5dfa59653e4b31cb8bb22fce5012aa72e6177682cf1b4f383d18e7425fe4dd9')
    source=sqlite3.connect(':memory:')
    source.deserialize(raw)
    source.execute('pragma query_only=on')
    check(source.execute('pragma integrity_check').fetchall()==[('ok',)])
    rows=source.execute('select product_id,quantity,updated_at from stock order by product_id').fetchall()
    check(len(rows)==6 and sum(x[1] for x in rows)==98)
address=f'127.0.0.1:{DB_PORT}'
secret=os.environ['LAB8_PASSWORD']
check(len(secret)==64 and all(x in '0123456789abcdef' for x in secret))
url=f'postgresql://lab8_owner:{secret}@{address}/lab8_history'
db=psycopg.connect(url,autocommit=True)
check(db.execute("select current_database(),current_user,to_regclass('public.inventory')").fetchone()==('lab8_history','lab8_owner',None))
check(not db.execute("select 1 from pg_database where datname not in ('lab8_history','template0','template1','postgres')").fetchall())
broker=AdminClient({'bootstrap.servers':BROKER})
topic='inventory.events.v1.history'
check(topic not in broker.list_topics(timeout=10).topics)
folder=Path('.private')
folder.mkdir(mode=0o700)
sp.run(['node','node_modules/prisma/build/index.js','migrate','deploy','--config','prisma7.config.ts'],env=dict(os.environ,DATABASE_URL=url),check=True)
with db.transaction():
    for i,q,t in rows:
        db.execute('insert into inventory(id,product_id,quantity,updated_at) values(gen_random_uuid(),%s,%s,%s)',(i,q,datetime.strptime(t,'%Y-%m-%dT%H:%M:%SZ')))
    check(db.execute('select product_id,quantity from inventory order by 1').fetchall()==[(i,q) for i,q,_ in rows])
broker.create_topics([NewTopic(topic,3,1,config={'retention.ms':'604800000'})])[topic].result(15)
rdname='inventory_dashboard_history'
db.execute('create database '+rdname)
rd=psycopg.connect(url.replace('lab8_history',rdname),autocommit=True)
rd.execute('revoke all on database inventory_dashboard_history from public')
rd.execute(Path('dashboard/schema.sql').read_text())
for role in ['writer','outbox','consumer','api']:
    name='lab8_'+role
    pw=secrets.token_hex(32)
    db.execute(sql.SQL('create role {} login password {}').format(sql.Identifier(name),sql.Literal(pw)))
    if role=='writer':
        db.execute('grant select,insert,update on inventory,reservation,reservation_item,stock_movement to lab8_writer')
        db.execute('grant select,insert on inventory_outbox to lab8_writer')
        cfg={'DATABASE_URL':f'postgresql://{name}:{pw}@{address}/lab8_history'}
    elif role=='outbox':
        db.execute('grant select,update(attempts,published_at) on inventory_outbox to lab8_outbox')
        cfg={'PUBLISH_PASSWORD':pw}
    else:
        rd.execute('grant connect on database inventory_dashboard_history to '+name)
        rd.execute('grant select on inventory_projection to '+name)
        cfg={'READ_CONFIG':json.dumps(dict(db=rdname,user=name,password=pw))}
        if role=='consumer':
            rd.execute('grant insert,update on inventory_projection to '+name)
            rd.execute('grant select,insert on processed_events to '+name)
            cfg['READ_GROUP']='dashboard_history_v1'
        else:cfg['READ_TOKEN']=secrets.token_hex(32)
    cfg.update(LAB8_DB_PORT=str(DB_PORT),LAB8_KAFKA_PORT=str(KAFKA_PORT))
    (folder/role).write_text(json.dumps(cfg))
