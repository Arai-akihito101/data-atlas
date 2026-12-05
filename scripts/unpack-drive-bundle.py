"""Extract a hash-verified portable DATA ATLAS ZIP into a fresh directory."""
from pathlib import Path
import shutil
import stat
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as source:
    entries = source.infolist()
    names = {entry.filename for entry in entries}
    if len(entries) != len(names) or len(entries) > 20000 or sum(entry.file_size for entry in entries) > 1024**3:
        raise ValueError("Backup ZIP exceeds structural bounds")
    for entry in entries:
        name = entry.filename.rstrip("/")
        parts = name.split("/")
        if parts[0] != "bundle" or any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts):
            raise ValueError("Invalid backup archive path")
        target = Path(sys.argv[2], *parts)
        if entry.is_dir():
            target.mkdir(parents=True, exist_ok=True)
        else:
            if not stat.S_ISREG(entry.external_attr >> 16):
                raise ValueError("Unexpected backup archive entry type")
            target.parent.mkdir(parents=True, exist_ok=True)
            with target.open("xb") as output, source.open(entry) as payload:
                shutil.copyfileobj(payload, output)
