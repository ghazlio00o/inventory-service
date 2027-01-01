"""Install only on this Compose project's empty database and topic."""
import json, os, sys
from pathlib import Path
import psycopg
from confluent_kafka.admin import AdminClient
from ports import BROKER, CONTAINER, DB_HOST, DB_PORT
from provisioning import TOPIC, check, provision

roles = ('writer', 'outbox', 'consumer', 'api')
marker = Path('/owner/installed')

def config(role):
    return Path('/roles') / role / 'config'

def save(role, cfg):
    check(role in roles)
    with config(role).open('x') as f:
        json.dump(cfg, f)
    os.chown(config(role), 1000, 1000)
    config(role).chmod(0o400)

def main():
    os.umask(0o077)
    check(CONTAINER and DB_HOST == 'db' and DB_PORT == 5432 and BROKER == 'kafka:9092')
    secret = Path('/owner/password').read_text()
    with psycopg.connect(host=DB_HOST, port=DB_PORT, user='lab8_owner',
                         password=secret, dbname='lab8_history', autocommit=True) as db:
        check(db.execute('select pg_try_advisory_lock(812014)').fetchone()[0])
        identity = str(db.execute('select system_identifier from pg_control_system()').fetchone()[0])
        tables = {r[0] for r in db.execute("select tablename from pg_tables where schemaname='public'")}
        broker = AdminClient({'bootstrap.servers': BROKER})
        if marker.exists():
            check(marker.read_text() == identity and all(config(r).is_file() for r in roles))
            check({'inventory','reservation','reservation_item','stock_movement','inventory_outbox','_prisma_migrations'} <= tables)
            check(TOPIC in broker.list_topics(timeout=12).topics)
            print('Existing installation verified. No provisioning.')
            return
        check(not tables and not any(config(r).exists() for r in roles))
        check(not db.execute("select 1 from pg_roles where rolname in ('lab8_writer','lab8_api','lab8_consumer','lab8_outbox')").fetchall())
        provision('db:5432', secret, [], lambda: None, save)
        with marker.open('x') as f:
            f.write(identity)
        print('Fresh Inventory installation complete.')

if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        sys.exit('Inventory provisioning stopped: ' + type(exc).__name__)
