#!/usr/bin/env python3
"""Extract zstd-compressed RPM payloads (cpio newc) without rpm tools.

Used for Oracle's MySQL aarch64 RPMs: Oracle ships no Debian arm64 packages, and the generic
aarch64 tarball is ~1 GB (debug build + test suite) versus ~70 MB of RPMs.
Usage: rpm-extract.py DEST file.rpm...   (needs Python >= 3.14 for compression.zstd)
"""
import os
import stat
import sys
from compression import zstd

ZSTD_MAGIC = b'\x28\xb5\x2f\xfd'


def extract(rpm_path: str, dest: str) -> int:
    data = open(rpm_path, 'rb').read()
    off = data.find(ZSTD_MAGIC)
    if off < 0:
        raise SystemExit(f'{rpm_path}: no zstd payload')
    cpio = zstd.decompress(data[off:])
    pos, n = 0, 0
    while True:
        if cpio[pos:pos + 6] != b'070701':
            raise SystemExit(f'{rpm_path}: bad cpio header at {pos}')
        f = [int(cpio[pos + 6 + i * 8: pos + 14 + i * 8], 16) for i in range(13)]
        mode, filesize, namesize = f[1], f[6], f[11]
        name_start = pos + 110
        name = cpio[name_start:name_start + namesize - 1].decode()
        data_start = (name_start + namesize + 3) & ~3
        body = cpio[data_start:data_start + filesize]
        pos = (data_start + filesize + 3) & ~3
        if name == 'TRAILER!!!':
            return n
        rel = os.path.normpath(name.lstrip('./'))
        if rel.startswith('..'):
            raise SystemExit(f'unsafe path {name}')
        out = os.path.join(dest, rel)
        if stat.S_ISDIR(mode):
            os.makedirs(out, exist_ok=True)
            continue
        os.makedirs(os.path.dirname(out), exist_ok=True)
        if os.path.lexists(out):
            os.remove(out)
        if stat.S_ISLNK(mode):
            os.symlink(body.decode(), out)
        elif stat.S_ISREG(mode):
            with open(out, 'wb') as fh:
                fh.write(body)
            os.chmod(out, stat.S_IMODE(mode) & 0o755)
        n += 1


if __name__ == '__main__':
    dest = sys.argv[1]
    for p in sys.argv[2:]:
        print(p, extract(p, dest), 'files')
