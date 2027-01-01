"""Single active Inventory publisher for the clean installation."""
import signal, threading, datetime, json, os, sys, psycopg
from confluent_kafka import Producer
def require(ok):
    if not ok: raise ValueError("Invalid Inventory publisher configuration")
from ports import DB_HOST, CONTAINER, BROKER, DB_PORT
from contextlib import ExitStack
TOPIC="inventory.events.v1.history"
stop=threading.Event()
HEADS="""WITH heads AS (
 SELECT event_id FROM inventory_outbox e WHERE published_at IS NULL
 AND NOT EXISTS (SELECT 1 FROM inventory_outbox p WHERE p.aggregate_id=e.aggregate_id
 AND p.aggregate_version<e.aggregate_version AND p.published_at IS NULL)
 ORDER BY occurred_at,event_id LIMIT %s)
 UPDATE inventory_outbox SET attempts=attempts+1 FROM heads
 WHERE inventory_outbox.event_id=heads.event_id
 RETURNING inventory_outbox.event_id,aggregate_id,aggregate_version,event_type,schema_version,occurred_at,payload"""

def envelope(row):
    eid,key,version,kind,schema,when,payload=row
    event=dict(eventId=str(eid),aggregateId=key,aggregateVersion=version,eventType=kind,
               schemaVersion=schema,source='inventory-service',payload=payload,
               occurredAt=when.astimezone(datetime.timezone.utc).isoformat().replace('+00:00','Z'))
    if payload.get('orderId'): event['correlationId']=payload['orderId']
    return event

def backoff(errors):
    return min(30,2**min(errors,5))

def history_session():
    db=psycopg.connect(host=DB_HOST,port=DB_PORT,dbname='lab8_history',user='lab8_outbox',password=os.environ['PUBLISH_PASSWORD'],autocommit=True,connect_timeout=4)
    require(db.execute("select current_database(),current_user").fetchone()==('lab8_history','lab8_outbox'))
    return db

def publish(name,once=False,after_ack=None):
    require(name=='lab8_history')
    batch=int(os.getenv('OUTBOX_BATCH','20'))
    interval=float(os.getenv('OUTBOX_POLL_SECONDS','1'))
    require(1<=batch<=100 and .05<=interval<=60)
    errors=0
    while not stop.is_set():
        try:
            with history_session() as db, ExitStack() as cleanup:
                sql=db.execute
                if not sql('select pg_try_advisory_lock(812013)').fetchone()[0]:
                    print('standby',flush=True)
                    if once: return
                    stop.wait(interval)
                    continue
                producer=None
                while not stop.is_set():
                    rows=sql(HEADS,(batch,)).fetchall()
                    if not rows:
                        if once: return
                        stop.wait(interval)
                        continue
                    if producer is None:
                        producer=Producer({'bootstrap.servers':BROKER,'transactional.id':'inventory-'+name,
                            'acks':'all','transaction.timeout.ms':15000,'log_level':0,
                            'allow.auto.create.topics':False})
                        cleanup.callback(producer.close)
                        producer.init_transactions(10)
                        # If the session disappeared during initialization, a successor
                        # may already have published these heads. Never send stale rows.
                        sql('select 1')
                    producer.begin_transaction()
                    delivered=[]
                    for row in rows:
                        producer.produce(TOPIC,key=str(row[1]),value=json.dumps(envelope(row)),
                                         on_delivery=lambda err,msg: delivered.append(err))
                    require(producer.flush(10)==0 and len(delivered)==len(rows) and not any(delivered))
                    producer.commit_transaction(10)
                    if after_ack: after_ack()
                    marked=sql('update inventory_outbox set published_at=clock_timestamp() where event_id=any(%s) and published_at is null',([r[0] for r in rows],))
                    require(marked.rowcount==len(rows))
                    print('acknowledged',len(rows),flush=True)
                    errors=0
        except Exception as exc:
            print('publish failure',type(exc).__name__,flush=True)
            if once: raise SystemExit(2)
            stop.wait(backoff(errors))
            errors+=1

if __name__=='__main__':
    for sig in [signal.SIGINT,signal.SIGTERM]:
        signal.signal(sig,lambda *_:stop.set())
    publish(sys.argv[1],'--drain' in sys.argv)
