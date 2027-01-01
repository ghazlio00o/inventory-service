"""Common fresh-install logic. Each launcher verifies its own deployment first."""
import json, os, secrets, subprocess as sp
from datetime import datetime
from pathlib import Path
import psycopg
from psycopg import sql
from confluent_kafka.admin import AdminClient, NewTopic
from ports import BROKER, DB_PORT, KAFKA_PORT

TOPIC = 'inventory.events.v1.history'

def check(value):
    if not value:
        raise RuntimeError('Expected fresh inventorylab resources')

def provision(address, secret, rows, prepare, save):
    check(len(secret)==64 and all(x in '0123456789abcdef' for x in secret))
    url=f'postgresql://lab8_owner:{secret}@{address}/lab8_history'
    db=psycopg.connect(url,autocommit=True)
    check(db.execute("select current_database(),current_user,to_regclass('public.inventory')").fetchone()==('lab8_history','lab8_owner',None))
    check(not db.execute("select 1 from pg_database where datname not in ('lab8_history','template0','template1','postgres')").fetchall())
    broker=AdminClient({'bootstrap.servers':BROKER})
    topic=TOPIC
    check(topic not in broker.list_topics(timeout=10).topics)
    prepare()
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
            db.execute('grant select on inventory to lab8_writer')
            db.execute('grant select,insert on reservation,reservation_item,stock_movement to lab8_writer')
            db.execute('grant update(reserved_quantity,updated_at) on inventory to lab8_writer')
            db.execute('grant update(status,updated_at) on reservation to lab8_writer')
            check(db.execute("""select
                not has_any_column_privilege('lab8_writer','stock_movement','UPDATE') and
                not has_any_column_privilege('lab8_writer','reservation_item','UPDATE') and
                not has_column_privilege('lab8_writer','inventory','quantity','UPDATE') and
                not has_column_privilege('lab8_writer','reservation','order_id','UPDATE') and
                has_column_privilege('lab8_writer','inventory','reserved_quantity','UPDATE') and
                has_column_privilege('lab8_writer','reservation','status','UPDATE')""").fetchone()==(True,))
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
        save(role,cfg)
