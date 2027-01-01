import os, re

def port(name, default):
    value = os.getenv(name, str(default))
    if not re.fullmatch('[1-9][0-9]{0,4}', value) or int(value)>65535:
        raise ValueError('Invalid ' + name)
    return int(value)

DB_PORT = port('LAB8_DB_PORT', 58432)
KAFKA_PORT = port('LAB8_KAFKA_PORT', 59092)
if DB_PORT == KAFKA_PORT:
    raise ValueError('Database and broker ports must differ')
CONTAINER = os.getenv('INVENTORY_DOCKER') == '1'
DB_HOST = 'db' if CONTAINER else '127.0.0.1'
BROKER = f'kafka:{KAFKA_PORT}' if CONTAINER else f'127.0.0.1:{KAFKA_PORT}'
