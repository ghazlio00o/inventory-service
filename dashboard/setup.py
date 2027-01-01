"""One-time setup only for a fresh inventorylab Compose project."""
import hashlib,json,os,sqlite3,subprocess as sp,sys,zipfile
from pathlib import Path
from provisioning import check, provision
from ports import CONTAINER, DB_PORT, KAFKA_PORT
check(not CONTAINER)
import re
project = os.getenv('COMPOSE_PROJECT_NAME', 'inventorylab')
if not re.fullmatch(r'inventorylab(?:_[a-z0-9]{6,24})?', project):
    raise ValueError('Invalid installation project')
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
folder=Path('.private')
provision(f'127.0.0.1:{DB_PORT}', os.environ['LAB8_PASSWORD'], rows,
          lambda: folder.mkdir(mode=0o700),
          lambda role,cfg: (folder/role).write_text(json.dumps(cfg)))
