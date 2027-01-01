"""Opt-in test for the managed local namespace. Retains one synthetic product per run."""
import json
import os
import secrets
import subprocess

NS = os.getenv('INVENTORY_NAMESPACE', 'inventory-local')
CONTEXT = 'kind-' + os.getenv('INVENTORY_KIND_CLUSTER', 'inventory-local')


def kube(*args, stdin=None):
    return subprocess.check_output(
        ['kubectl', '--context', CONTEXT, '-n', NS, *args],
        input=stdin, text=True, timeout=150).strip()


def sql(query, db='lab8_history'):
    return kube('exec', 'db-0', '-c', 'db', '--', 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1',
                '-U', 'lab8_owner', '-d', db, '-c', query)


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


# Keep the read credential inside its own pod.
HTTP = r"""
import json, sys, time, urllib.request, urllib.error, concurrent.futures, threading
product = int(sys.argv[1])
gateway = 'http://gateway:8080'
writer = 'http://inventory-service:8083'
proxy = gateway + '/inventory'
path = '/api/inventory/'
dashboard = '/api/dashboard/inventory'
token = json.load(open('/run/role/config'))['READ_TOKEN']
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args):return None
def call(base,route,body=None,auth=None):
    headers={'Authorization':'Bearer '+auth} if auth else {}
    if body:headers['Content-Type']='application/json'
    req=urllib.request.Request(base+route,json.dumps(body).encode() if body else None,headers)
    try:r=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect()).open(req,timeout=20)
    except urllib.error.HTTPError as e:r=e
    return r.status,json.load(r)
def cart(suffix,qty):
    return dict(orderId='kind-'+str(product)+'-'+suffix,items=[dict(productId=product,quantity=qty)])
def verify(reserved):
    expect=dict(productId=product,quantity=10,reservedQuantity=reserved,availableQuantity=10-reserved)
    assert call(writer,path+str(product))==call(proxy,path+str(product))==(200,dict(expect,stock=10-reserved))
    start=time.monotonic()
    while time.monotonic()-start<40:
        code,data=call(proxy,dashboard,auth=token)
        if code==200 and expect in data['products']:
            print('REST and dashboard',product,reserved,10-reserved,round(time.monotonic()-start,3))
            return
        time.sleep(.25)
    raise RuntimeError('Projection timeout')
assert call(gateway,'/registry/services')[1]['services']['inventory-service']==writer
assert call(proxy,'/health/ready')==call(writer,'/health/ready')==(200,{'status':'ready','service':'inventory'})
assert call(proxy,dashboard)[0]==call(proxy,dashboard,auth='invalid')[0]==401
assert call(proxy,dashboard+'?x=1',auth=token)[0]==400
verify(0)
assert call(proxy,path+'check',cart('a',10))==(200,{'available':True})
assert call(proxy,path+'check',cart('a',0))[0]==400
assert call(proxy,path+'reserve',cart('a',11))[0]==409
for base in [proxy,writer,proxy]:
    assert call(base,path+'reserve',cart('a',2))==(200,{'success':True})
assert call(proxy,path+'reserve',cart('a',3))[0]==409
verify(2)
for base in [proxy,writer,proxy]:
    assert call(base,path+'release',cart('a',2))==(200,{'success':True})
assert call(proxy,path+'reserve',cart('a',2))[0]==409
verify(0)
barrier=threading.Barrier(3)
def race(i):
    barrier.wait(10)
    return call(proxy,path+'reserve',cart(str(i),7))
with concurrent.futures.ThreadPoolExecutor(3) as pool:
    results=list(pool.map(race,range(3)))
print('Concurrent',results)
assert sorted(code for code,_ in results)==[200,409,409]
assert all(body['code']=='INSUFFICIENT_STOCK' for code,body in results if code==409)
verify(7)
winner=next(i for i,r in enumerate(results) if r[0]==200)
assert call(proxy,path+'release',cart(str(winner),7))[0]==200
verify(0)
"""

KAFKA = r"""
import sys, json, time
from confluent_kafka import Consumer, TopicPartition
product=int(sys.argv[1])
topic='inventory.events.v1.history'
c=Consumer({'bootstrap.servers':'kafka:9092','group.id':'inventory-audit','enable.auto.commit':False,'isolation.level':'read_committed'})
c.assign([TopicPartition(topic,p,0) for p in range(3)])
events=[]
end=time.monotonic()+15
while time.monotonic()<end:
    m=c.poll(.5)
    if m is None:
        if len(events)>=5:break
        continue
    if m.error():raise RuntimeError(m.error())
    if m.key()==str(product).encode():events.append(json.loads(m.value()))
c.close()
print(json.dumps(events))
"""


def main():
    require(kube('get','namespace',NS,'-o','jsonpath={.metadata.labels.inventory-managed}')=='inventory-deploy','Wrong namespace')
    require(sql('select count(*) from _prisma_migrations where finished_at is not null')=='2','Migrations')
    product = 1000000000 + secrets.randbelow(1000000000)
    print('Synthetic product', product, flush=True)
    sql(f'insert into inventory(id,product_id,quantity,updated_at) values(gen_random_uuid(),{product},10,now())')
    print(kube('exec','-i','deploy/dashboard','--','python','-',str(product),stdin=HTTP))
    for n, expected in [('10','true'), ('11','false')]:
        print(kube('exec','deploy/grpc','--','python','docs/lab4_grpc_demo.py','--probe',str(product),n,expected))
    require(sql(f'select quantity,reserved_quantity from inventory where product_id={product}')=='10|0','Stock')
    require(sql(f'select count(*),count(distinct (reservation_id,type)) from stock_movement where product_id={product}')=='4|4','Movements')
    require(sql(f'select quantity,reserved_quantity,aggregate_version from inventory_projection where product_id={product}','inventory_dashboard_history')=='10|0|5','Projection')
    rows=json.loads(sql(f"select json_agg(json_build_array(event_id,aggregate_version,event_type,payload) order by aggregate_version) from inventory_outbox where aggregate_id={product} and published_at is not null"))
    records=json.loads(kube('exec','-i','deploy/consumer','--','python','-',str(product),stdin=KAFKA))
    messages=[[e['eventId'],e['aggregateVersion'],e['eventType'],e['payload']] for e in records]
    ids=sql(f'select event_id from processed_events where aggregate_id={product}','inventory_dashboard_history').splitlines()
    require(len(rows)==5 and rows==messages and set(ids)=={r[0] for r in rows}, 'Outbox/Kafka/CQRS mismatch')
    print('PASS: 5 published events matched, 4 distinct stock movements, stock restored')


if __name__=='__main__':
    main()
