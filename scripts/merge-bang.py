#!/usr/bin/env python3
"""Merge vision-labelled 刘海 (bang) results into data/style-overrides.json.

Usage: python3 scripts/merge-bang.py '/tmp/bang1004/bang*.json' [--write]
Each input file is a JSON array of {id, bang}. Records that already have a
override keep their form/up; only bang (and st, when it was a combined label)
is refreshed.
"""
import json, glob, sys, collections

ALLOWED = {'齐刘海', '空气刘海', '碎刘海', '斜分', '侧分', '中分', '无刘海'}
pattern = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else '/tmp/bang1004/bang*.json'
rows = {}
bad = []
for f in sorted(glob.glob(pattern)):
    try:
        data = json.load(open(f))
    except Exception as e:
        print('skip', f, e); continue
    for r in data:
        if set(r) != {'id', 'bang'} or r['bang'] not in ALLOWED:
            bad.append((f, r)); continue
        rows[r['id']] = r['bang']
print('parts-covered', len(glob.glob(pattern)), 'ids', len(rows), 'bad', len(bad))

path = 'data/style-overrides.json'
ov = json.load(open(path))
added = updated = 0
for rid, bang in rows.items():
    cur = ov.get(rid)
    if cur is None:
        ov[rid] = {'bang': bang}
        added += 1
    else:
        cur['bang'] = bang
        if cur.get('form'):
            cur['st'] = bang + '·' + cur['form']
        updated += 1
print('added', added, 'updated', updated, 'total', len(ov))
print('bang dist', collections.Counter(v.get('bang') for v in ov.values()).most_common())
if '--write' in sys.argv:
    json.dump(ov, open(path, 'w'), ensure_ascii=False, indent=0, sort_keys=True)
    print('wrote', path)
