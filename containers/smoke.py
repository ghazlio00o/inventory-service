"""Opt-in local Compose test. Adds one synthetic product and two orders per run."""
import concurrent.futures
import json
import os
import secrets
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ['docker', 'compose', '-f', 'compose.inventory.yaml']
GATEWAY = 'http://127.0.0.1:' + str(int(os.getenv('GATEWAY_HOST_PORT', '8080')))
WRITER = 'http://127.0.0.1:' + str(int(os.getenv('REST_HOST_PORT', '8083')))
PROXY = GATEWAY + '/inventory'
API = '/api/inventory/'
DASH = '/api/dashboard/inventory'


def execute(service, *cmd):
    return subprocess.check_output(COMPOSE + ['exec', '-T', service, *cmd],
                                   cwd=ROOT, text=True, timeout=30).strip()


def sql(query, db='lab8_history'):
    return execute('db', 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-U', 'lab8_owner', '-d', db, '-c', query)


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


class LocalOnly(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def call(base, path, data=None, token=None):
    headers = {'Authorization': 'Bearer ' + token} if token else {}
    if data is not None:
        headers['Content-Type'] = 'application/json'
    request = urllib.request.Request(base + path, None if data is None else json.dumps(data).encode(), headers)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), LocalOnly())
    try:
        response = opener.open(request, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    return response.status, json.load(response)


def main():
    check(call(GATEWAY, '/registry/services')[1]['services'].get('inventory-service') ==
          'http://inventory-service:8083', 'Check the Docker registry before testing')
    check(call(PROXY, '/health/ready') == call(WRITER, '/health/ready') ==
          (200, {'status': 'ready', 'service': 'inventory'}), 'Readiness failed')
    check(sql("select count(*) from _prisma_migrations where finished_at is not null") == '2', 'Migrations')
    check(call(PROXY, DASH)[0] == call(PROXY, DASH, token='invalid')[0] == 401, 'Dashboard authentication')
    token = execute('dashboard', 'python', '-c', "import json;print(json.load(open('/run/role/config'))['READ_TOKEN'])")
    product = 1000000000 + secrets.randbelow(1000000000)
    order = 'docker-' + str(product)

    def verify(reserved, version):
        start = time.monotonic()
        expected = dict(productId=product, quantity=10, reservedQuantity=reserved, availableQuantity=10-reserved)
        for base in (WRITER, PROXY):
            check(call(base, API + str(product)) == (200, dict(expected, stock=10-reserved)), 'Stock')
        while time.monotonic() - start < 45:
            status, obj = call(PROXY, DASH, token=token)
            if status == 200 and expected in obj['products']:
                break
            time.sleep(.25)
        else:
            raise RuntimeError('Dashboard did not converge')
        check(sql(f"select quantity,reserved_quantity from inventory where product_id={product}") ==
              f'10|{reserved}', 'SQL stock')
        check(sql(f"select count(*) from stock_movement where product_id={product}") == str(version-1), 'Movements')
        check(sql(f"select count(*),count(published_at),max(aggregate_version) from inventory_outbox where aggregate_id={product}") ==
              f'{version}|{version}|{version}', 'Outbox')
        check(sql(f"select count(*) from processed_events where aggregate_id={product}", 'inventory_dashboard_history') ==
              str(version), 'Processed events')
        print(product, 'reserved', reserved, 'version', version, 'visible after', round(time.monotonic()-start, 3), 's', flush=True)

    def cart(name, n):
        return dict(orderId=name, items=[dict(productId=product, quantity=n)])

    sql(f"insert into inventory(id,product_id,quantity,updated_at) values(gen_random_uuid(),{product},10,now())")
    verify(0, 1)
    check(call(PROXY, API+'check', cart(order, 10)) == (200, {'available': True}), 'Availability')
    check(call(PROXY, API+'check', cart(order, 0))[0] == 400, 'Invalid quantity')
    check(call(PROXY, API+'reserve', cart(order, 11))[0] == 409, 'Insufficient stock')
    for base in (PROXY, WRITER, PROXY):
        check(call(base, API+'reserve', cart(order, 2)) == (200, {'success': True}), 'Reserve')
    check(call(PROXY, API+'reserve', cart(order, 3))[0] == 409, 'Basket conflict')
    verify(2, 2)
    for base in (PROXY, WRITER, PROXY):
        check(call(base, API+'release', cart(order, 2)) == (200, {'success': True}), 'Release')
    check(call(PROXY, API+'reserve', cart(order, 2))[0] == 409, 'Reopening order')
    verify(0, 3)
    orders = [cart(order+'-'+str(i), 7) for i in range(3)]
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        results = list(pool.map(lambda data: call(PROXY, API+'reserve', data), orders))
    print('Concurrent reservations', results)
    check(sorted(code for code, _ in results) == [200,409,409], 'Concurrency')
    verify(7, 4)
    execute('grpc', 'python', 'docs/lab4_grpc_demo.py', '--probe', str(product), '4', 'false')
    winner = orders[next(i for i, result in enumerate(results) if result[0] == 200)]
    check(call(PROXY, API+'release', winner)[0] == 200, 'Final release')
    verify(0, 5)
    execute('grpc', 'python', 'docs/lab4_grpc_demo.py', '--probe', str(product), '10', 'true')
    print('PASS', product, flush=True)


if __name__ == '__main__':
    main()
