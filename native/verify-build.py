"""Compare complete PE bytes after masking only COFF timestamp and Module MVID.

Does not load or execute assemblies. Every other byte must match; unlike reflected
IL comparisons this includes resources, imports, constants, signatures and metadata.
"""
from pathlib import Path
import hashlib
import json
import os
import struct
import uuid



def sha(data):
    return hashlib.sha256(data).hexdigest()


def normalized(data):
    def u16(offset):
        return struct.unpack_from('<H', data, offset)[0]
    def u32(offset):
        return struct.unpack_from('<I', data, offset)[0]
    def u64(offset):
        return struct.unpack_from('<Q', data, offset)[0]
    assert data[:2] == b'MZ', 'Not MZ'
    pe = u32(0x3c)
    assert data[pe:pe + 4] == b'PE\x00\x00', 'Not PE'
    optional = pe + 24
    magic = u16(optional)
    assert magic in (0x10b, 0x20b), 'Not PE32/PE32+'
    section_start = optional + u16(pe + 20)
    sections = []
    for i in range(u16(pe + 6)):
        start = section_start + i * 40
        sections.append((u32(start + 12), u32(start + 16), u32(start + 20)))
    def rva_offset(rva, size):
        for address, raw_size, raw_offset in sections:
            if address <= rva and rva + size <= address + raw_size:
                offset = raw_offset + rva - address
                assert 0 <= offset <= offset + size <= len(data), 'RVA beyond file'
                return offset
        raise AssertionError('RVA not in section raw data')
    directories = optional + (112 if magic == 0x20b else 96)
    cli = rva_offset(u32(directories + 14 * 8), 72)
    metadata_size = u32(cli + 12)
    metadata = rva_offset(u32(cli + 8), metadata_size)
    assert data[metadata:metadata + 4] == b'BSJB', 'Not CLI metadata'
    streams_header = metadata + ((16 + u32(metadata + 12) + 3) & ~3)
    stream_count = u16(streams_header + 2)
    cursor = streams_header + 4
    streams = {}
    for _ in range(stream_count):
        relative, size = u32(cursor), u32(cursor + 4)
        end = data.index(b'\x00', cursor + 8, cursor + 40)
        name = data[cursor + 8:end].decode('ascii')
        assert name not in streams
        assert relative + size <= metadata_size, 'Stream outside metadata'
        streams[name] = (metadata + relative, size)
        cursor = (end + 4) & ~3
    tables = streams['#~'][0]
    valid = u64(tables + 8)
    assert valid & 1, 'No Module table'
    heap_sizes = data[tables + 6]
    row_counts = tables + 24
    assert u32(row_counts) == 1, 'Expected exactly one Module row'
    first_row = row_counts + 4 * valid.bit_count()
    string_width = 4 if heap_sizes & 1 else 2
    guid_width = 4 if heap_sizes & 2 else 2
    index_offset = first_row + 2 + string_width
    mvid_index = u32(index_offset) if guid_width == 4 else u16(index_offset)
    guid_start, guid_size = streams['#GUID']
    assert 1 <= mvid_index and mvid_index * 16 <= guid_size, 'Invalid MVID index'
    mvid = guid_start + (mvid_index - 1) * 16
    timestamp = pe + 8
    assert timestamp + 4 <= mvid or mvid + 16 <= timestamp
    copy = bytearray(data)
    exclusions = []
    for name, offset, size in [('COFF.TimeDateStamp', timestamp, 4), ('Module.Mvid', mvid, 16)]:
        exclusions.append({'field': name, 'offset': offset, 'size': size, 'original_hex': data[offset:offset + size].hex()})
        copy[offset:offset + size] = b'\x00' * size
    return bytes(copy), {'masked_fields': exclusions, 'timestamp': u32(timestamp),
                         'mvid': str(uuid.UUID(bytes_le=data[mvid:mvid + 16])), 'metadata_streams': list(streams)}


def compare(left, right):
    a, b = left.read_bytes(), right.read_bytes()
    na, da = normalized(a)
    nb, db = normalized(b)
    ranges = []
    for i in range(min(len(a), len(b))):
        if a[i] != b[i]:
            if ranges and ranges[-1][1] == i:
                ranges[-1][1] += 1
            else:
                ranges.append([i, i + 1])
    return {'left': str(left), 'right': str(right), 'left_size': len(a), 'right_size': len(b),
            'left_sha256': sha(a), 'right_sha256': sha(b), 'raw_equal': a == b,
            'normalized_equal': na == nb, 'left_normalized_sha256': sha(na), 'right_normalized_sha256': sha(nb),
            'raw_differing_ranges_start_end_exclusive': ranges,
            'left_fields': da, 'right_fields': db}


if __name__ == '__main__':
    import argparse
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('published',type=Path)
    parser.add_argument('rebuilt',type=Path)
    args=parser.parse_args()
    result=compare(args.published,args.rebuilt)
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result['normalized_equal'] else 1)
