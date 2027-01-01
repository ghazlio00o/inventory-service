from pathlib import Path
import os,sys,runpy,json
mode=sys.argv[1]
if mode not in ['writer','api','consumer','outbox']:raise SystemExit(2)
os.environ.pop('LAB8_PASSWORD',None)
from ports import DB_PORT, KAFKA_PORT, CONTAINER
cfg=json.loads((Path('/run/role/config') if CONTAINER else Path('.private')/mode).read_text())
for key, value, default in [('LAB8_DB_PORT',DB_PORT,'58432'), ('LAB8_KAFKA_PORT',KAFKA_PORT,'59092')]:
    if key in os.environ and str(value)!=cfg.get(key, default):
        raise ValueError('Port differs from provisioned installation')
os.environ.update(cfg)
if mode=='writer':os.execlp('node','node','dist/src/server.js')
if mode=='outbox':
    sys.argv=['publisher.py','lab8_history']
    runpy.run_path('dashboard/publisher.py',run_name='__main__')
else:runpy.run_path('dashboard/runtime.py',run_name='__main__')
