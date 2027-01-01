"""Maintain one registration in the collective Gateway's in-memory registry."""
import json, time
from urllib.request import Request, urlopen

base = 'http://gateway:8080/registry/'
name = 'inventory-service'
address = 'http://inventory-service:8083'
body = json.dumps(dict(name=name, address=address)).encode()

def reconcile():
    with urlopen(base+'services', timeout=3) as res:
        current = json.load(res)['services'].get(name)
    if current == address:
        return
    if current is not None:
        raise RuntimeError('Conflicting registry entry')
    with urlopen(Request(base+'register', body, {'Content-Type':'application/json'}), timeout=3) as res:
        if json.load(res).get('address') != address:
            raise RuntimeError('Registration rejected')
    print('Inventory registered')

while True:
    try:
        reconcile()
    except (OSError, ValueError, KeyError, RuntimeError):
        print('Registry unavailable or conflicting entry, retrying')
    time.sleep(5)
