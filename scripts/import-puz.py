#!/usr/bin/env python3
"""Convert The Artisan of Glimmith .puz files into the pane-by-pane puzzle library.

The game stores its puzzle files as plain text inside a UE4 pak. Extract them first
(for example with trumank/repak plus the Oodle runtime DLL), then run:

    python scripts/import-puz.py <extracted-puzzles-dir> public/puzzles/originals.json

Every converted puzzle is canonicalised into pane-by-pane's Puzzle format and its
SOLUTION section becomes a region-label array. Compass clues, rotatable Palisade
patterns and the variable-width boards (S10/S11) are supported.
"""
from pathlib import Path
import json, sys, re

TRANSFORMS = [
    lambda x, y: (x, y),
    lambda x, y: (-y, x),
    lambda x, y: (-x, -y),
    lambda x, y: (y, -x),
    lambda x, y: (-x, y),
    lambda x, y: (y, x),
    lambda x, y: (x, -y),
    lambda x, y: (-y, -x),
]

def fixed_key(pts):
    mx = min(x for x, y in pts); my = min(y for x, y in pts)
    out = sorted(((x - mx, y - my) for x, y in pts), key=lambda p: (p[1], p[0]))
    return ';'.join(f'{x},{y}' for x, y in out)

def canonical(pts):
    return min(fixed_key([t(x, y) for x, y in pts]) for t in TRANSFORMS)

def load_text(p):
    raw = p.read_bytes()
    if raw.startswith(b'\xff\xfe'):
        return raw.decode('utf-16')
    return raw.decode('utf-8-sig')

RULE_DIRECTIVES = {
    'ADJACENT_SHAPES_DIFFERENT': 'mingle',
    'ADJACENT_SIZES_DIFFERENT': 'sizeSeparation',
    'ALL_SHAPES_DIFFERENT': 'mismatch',
    'ALL_SHAPES_SAME': 'match',
    'NO_3_WAY_INTERSECTIONS': 'loopy',
    'NO_4_WAY_INTERSECTIONS': 'bricky',
    'NO_RECTANGLES': 'nonBoxy',
    'ONLY_RECTANGLES': 'boxy',
    'ONE_SYMBOL_PER_REGION': 'solitude',
}

def convert(p):
    t = load_text(p).replace('\r', '')
    lines = t.split('\n')
    if 'PUZZLE' not in lines or 'DIMENSIONS' not in [l.split(' ')[0] for l in lines]:
        return None, 'no PUZZLE/DIMENSIONS', None
    pi = lines.index('PUZZLE')
    header = lines[:pi]
    if 'SOLUTION' not in lines:
        return None, 'no SOLUTION', None
    si = lines.index('SOLUTION')
    w = h = None
    shapes = {}
    directives = []
    clue_rules = []
    difficulty = None
    i = 0
    while i < len(header):
        line = header[i]
        if not line:
            i += 1; continue
        parts = line.split()
        key = parts[0]
        if key == 'VERSION':
            i += 1
        elif key == 'DIFFICULTY':
            difficulty = int(parts[1]); i += 1
        elif key == 'DIMENSIONS':
            w, h = int(parts[1]), int(parts[2]); i += 1
        elif key == 'SHAPE':
            sid, sh = int(parts[1]), int(parts[2])
            rows = header[i + 1:i + 1 + sh]
            pts = [(x, y) for y, row in enumerate(rows) for x, ch in enumerate(row) if ch == '#']
            shapes[sid] = canonical(pts)
            i += 1 + sh
        elif key == 'SHAPE_BANK':
            ids = [int(x) for x in parts[1:]]
            clue_rules.append({'type': 'shapeBank', 'shapes': [shapes[sid] for sid in ids]})
            i += 1
        elif key in ('AREA_EQUALS', 'AREA_AT_LEAST', 'AREA_AT_MOST'):
            n = int(parts[1])
            if key == 'AREA_EQUALS':
                clue_rules.append({'type': 'range', 'min': n, 'max': n})
            elif key == 'AREA_AT_LEAST':
                clue_rules.append({'type': 'range', 'min': n})
            else:
                clue_rules.append({'type': 'range', 'max': n})
            i += 1
        elif key in RULE_DIRECTIVES:
            clue_rules.append({'type': RULE_DIRECTIVES[key]})
            i += 1
        elif key == 'COMMENT':
            i += 1
        else:
            return None, f'unknown header directive {key}', None
    board = lines[pi + 1:pi + 1 + 2 * h + 1]
    sol = lines[si + 1:si + 1 + 2 * h + 1]
    if len(board) != 2 * h + 1 or len(sol) != 2 * h + 1:
        return None, 'short board/solution', None
    if any(len(board[2 * y]) != 3 * w + 1 for y in range(h + 1)) or any(len(l) != 3 * w + 1 for l in sol):
        return None, 'variable width', None
    # Cell rows can be a little wider when a Polyomino id has two digits
    # (S10, S11, ...). Walk each row so the following separators stay aligned.
    cell_tokens = []
    vedges = []
    for y in range(h):
        row = board[2 * y + 1]
        pos = 1  # skip the left boundary/placeholder
        toks = []
        ves = []
        for x in range(w):
            if row.startswith('U', pos):
                m = re.match(r'U\d*D\d*L\d*R\d*', row[pos:])
                if not m:
                    return None, f'bad compass token at {y},{x}', None
                tok = m.group(0)
            elif re.match(r'S\d\d', row[pos:pos + 3]):
                tok = row[pos:pos + 3]
            else:
                tok = row[pos:pos + 2]
            tok = tok.ljust(2)
            toks.append(tok)
            pos += len(tok)
            if x < w - 1:
                ves.append(row[pos] if pos < len(row) else ' ')
                pos += 1
        cell_tokens.append(toks)
        vedges.append(ves)
    active = [[cell_tokens[y][x] != '  ' for x in range(w)] for y in range(h)]
    clues = []
    walls = []
    holes = []
    rose = {}
    for y in range(h):
        for x in range(w):
            if not active[y][x]:
                holes.append(y * w + x); continue
            tok = cell_tokens[y][x]
            cell = y * w + x
            if tok == '..':
                pass
            elif re.fullmatch(r'\d+', tok):
                clues.append({'type': 'areaNumber', 'cell': cell, 'value': int(tok)})
            elif re.fullmatch(r'S\d+', tok):
                sid = int(tok[1:])
                clues.append({'type': 'polyomino', 'cell': cell, 'shape': shapes[sid]})
            elif re.fullmatch(r'P\d+', tok):
                sym = int(tok[1:]) - 1
                rose.setdefault(sym, []).append(cell)
            elif re.fullmatch(r'F\d+', tok):
                cls = int(tok[1:])
                class_mask = {0: 0, 1: 1, 2: 5, 3: 7, 4: 15, 7: 3}.get(cls)
                if class_mask is None:
                    return None, f'unknown palisade class {tok!r}', None
                clues.append({'type': 'palisade', 'cell': cell, 'sides': class_mask})
            elif tok.startswith('U'):
                m = re.fullmatch(r'U(\d*)D(\d*)L(\d*)R(\d*)', tok)
                if not m:
                    return None, f'bad compass token {tok!r}', None
                clue = {'type': 'compass', 'cell': cell}
                for key, val in zip(('up', 'down', 'left', 'right'), m.groups()):
                    if val != '':
                        clue[key] = int(val)
                clues.append(clue)
            else:
                return None, f'unknown cell token {tok!r}', None
    if rose:
        k = max(rose) + 1
        symbols = [{'cell': cell, 'symbol': sym} for sym, cells in rose.items() for cell in cells]
        clues.append({'type': 'rose', 'symbolCount': k, 'symbols': symbols})
    # edge clues
    for y in range(h):
        for x in range(w - 1):
            ch = vedges[y][x]
            a, b = y * w + x, y * w + x + 1
            if not (active[y][x] and active[y][x + 1]):
                continue
            if ch in ' |':
                pass
            elif ch == '#':
                walls.append({'a': a, 'b': b})
            elif ch == '=':
                clues.append({'type': 'gemini', 'edge': {'a': a, 'b': b}})
            elif ch == '!':
                clues.append({'type': 'delta', 'edge': {'a': a, 'b': b}})
            elif ch.isdigit():
                clues.append({'type': 'difference', 'edge': {'a': a, 'b': b}, 'value': int(ch)})
            elif ch in '<>':
                # vertical edge: a is left, b is right. '>' opens toward left (a larger).
                clues.append({'type': 'inequality', 'edge': {'a': a, 'b': b}, 'larger': 'a' if ch == '>' else 'b'})
            else:
                return None, f'unknown vertical edge {ch!r}', None
    for y in range(h - 1):
        for x in range(w):
            seg = board[2 * (y + 1)][1 + 3 * x:3 + 3 * x]
            a, b = y * w + x, (y + 1) * w + x
            if not (active[y][x] and active[y + 1][x]):
                continue
            if seg in ('--', '  '):
                pass
            elif seg == '##':
                walls.append({'a': a, 'b': b})
            elif seg == '==':
                clues.append({'type': 'gemini', 'edge': {'a': a, 'b': b}})
            elif seg == '!!':
                clues.append({'type': 'delta', 'edge': {'a': a, 'b': b}})
            elif seg in ('^^', 'vv'):
                # horizontal edge: a is above, b is below. 'vv' points down, so the top side is larger;
                # '^^' points up, so the bottom side is larger.
                clues.append({'type': 'inequality', 'edge': {'a': a, 'b': b}, 'larger': 'a' if seg == 'vv' else 'b'})
            elif re.fullmatch(r'-\d', seg):
                clues.append({'type': 'difference', 'edge': {'a': a, 'b': b}, 'value': int(seg[1])})
            else:
                return None, f'unknown horizontal edge {seg!r}', None
    # watchtower clues at vertices
    for y in range(h + 1):
        for x in range(w + 1):
            ch = board[2 * y][3 * x]
            if ch.isdigit():
                clues.append({'type': 'watchtower', 'x': x, 'y': y, 'count': int(ch)})
    puzzle = {'width': w, 'height': h, 'clues': clues + clue_rules}
    if holes:
        puzzle['holes'] = holes
    if walls:
        puzzle['walls'] = walls
    # solution labels via BFS using solution borders
    labels = [-1] * (w * h)
    lab = 0
    def border_v(yy, xx):
        # between (yy,xx) and (yy,xx+1)
        if xx < 0 or xx >= w - 1: return True
        return sol[2 * yy + 1][3 + 3 * xx] == '#'
    def border_h(yy, xx):
        # between (yy,xx) and (yy+1,xx)
        if yy < 0 or yy >= h - 1: return True
        return sol[2 * (yy + 1)][1 + 3 * xx:3 + 3 * xx] == '##'
    for y in range(h):
        for x in range(w):
            if not active[y][x] or labels[y * w + x] != -1:
                continue
            stack = [(y, x)]; labels[y * w + x] = lab
            while stack:
                yy, xx = stack.pop()
                for dy, dx, wall in ((0, -1, border_v(yy, xx - 1)), (0, 1, border_v(yy, xx)),
                                     (-1, 0, border_h(yy - 1, xx)), (1, 0, border_h(yy, xx))):
                    if wall: continue
                    ny, nx = yy + dy, xx + dx
                    if 0 <= ny < h and 0 <= nx < w and active[ny][nx] and labels[ny * w + nx] == -1:
                        labels[ny * w + nx] = lab; stack.append((ny, nx))
            lab += 1
    return puzzle, None, {'labels': labels, 'difficulty': difficulty, 'id': str(p)}

def main():
    if len(sys.argv) != 3:
        raise SystemExit('usage: python scripts/import-puz.py <puzzles-dir> <originals.json>')
    root = Path(sys.argv[1]); out = Path(sys.argv[2])
    out.parent.mkdir(parents=True, exist_ok=True)
    reasons = {}
    records = []
    skipped = []
    for p in sorted(root.rglob('*.puz')):
        rel = p.relative_to(root)
        if 'Data' in rel.parts: continue
        puzzle, err, extra = convert(p)
        if err:
            reasons[err] = reasons.get(err, 0) + 1
            skipped.append((str(rel), err))
            continue
        records.append({
            'id': '/'.join(rel.parts[4:])[:-4] if rel.parts[-1].endswith('.puz') else '/'.join(rel.parts[4:]),
            'stars': extra['difficulty'],
            'difficulty': extra['difficulty'],
            'puzzle': puzzle,
            'solution': extra['labels'],
        })
    print('converted', len(records), 'skipped', len(skipped), 'reasons', reasons)
    out.write_text(json.dumps(records, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
    # quick distribution
    from collections import Counter
    c = Counter()
    for it in records:
        for cl in it['puzzle']['clues']:
            c[cl['type']] += 1
    print('clues:', dict(c))

if __name__ == '__main__':
    main()
