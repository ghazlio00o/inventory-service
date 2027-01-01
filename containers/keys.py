import os, secrets
from pathlib import Path
os.umask(0o077)
key = Path('/owner/password')
if not key.exists():
    with key.open('x') as f:
        f.write(secrets.token_hex(32))
os.chown(key, 999, 999)  # postgres in the pinned Debian image
