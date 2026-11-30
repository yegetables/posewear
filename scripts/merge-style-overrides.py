import json, glob, sys, collections
parts = sorted(glob.glob(sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith('--') else '/tmp/st904/part*.json'))
out = {}
bad = []
for f in parts:
    try: rows = json.load(open(f))
    except Exception as e: print('skip', f, e); continue
    for r in rows:
        if set(r) != {'id','up','bang','form','st'}: bad.append((f, r.get('id'))); continue
        out[r['id']] = r

print('parts', len(parts), 'unique ids', len(out), 'bad', len(bad))
c = collections.Counter(r['form'] for r in out.values())
print('forms', c.most_common())
print('bang', collections.Counter(r['bang'] for r in out.values()).most_common())
print('up', collections.Counter(r['up'] for r in out.values()))
COARSE = {'直发':'直发','内扣':'直发','外翘':'直发','一刀切':'直发','层次剪':'直发',
          '大波浪':'卷发','螺旋烫':'卷发','盘发':'扎发','马尾':'扎发','丸子头':'扎发','狼尾':'狼尾'}
if '--coarse' in sys.argv:
    for r in out.values():
        r['form_raw'] = r['form']; r['form'] = COARSE[r['form']]; r['st'] = r['bang'] + '·' + r['form']
    print('coarse', collections.Counter(r['form'] for r in out.values()).most_common())
if '--write' in sys.argv:
    json.dump(out, open('data/style-overrides.json','w'), ensure_ascii=False, indent=0, sort_keys=True)
    print('wrote data/style-overrides.json')
