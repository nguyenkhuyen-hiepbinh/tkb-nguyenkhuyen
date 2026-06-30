"""
Hệ thống Thời Khóa Biểu — Trường THCS & THPT Nguyễn Khuyến
Flask + SQLite (local) / PostgreSQL (Render)
"""
import os, re, io, unicodedata
from datetime import date
from flask import Flask, request, jsonify, render_template, send_file, g
import openpyxl

app = Flask(__name__)

# ─── Database: tự động chọn SQLite (local) hoặc PostgreSQL (Render) ───────────
_DB_URL = os.environ.get('DATABASE_URL', '')
if _DB_URL.startswith('postgres://'):          # Render dùng postgres://, cần đổi
    _DB_URL = _DB_URL.replace('postgres://', 'postgresql://', 1)
USE_PG = _DB_URL.startswith('postgresql')

if USE_PG:
    import psycopg2, psycopg2.extras
    def _connect():
        conn = psycopg2.connect(_DB_URL)
        conn.autocommit = False
        return conn
else:
    import sqlite3
    _SQLITE_PATH = os.path.join(os.path.dirname(__file__), 'tkb.db')
    def _connect():
        conn = sqlite3.connect(_SQLITE_PATH, detect_types=sqlite3.PARSE_DECLTYPES)
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA journal_mode=WAL')
        conn.execute('PRAGMA foreign_keys=ON')
        return conn

def Q(sql):
    """Chuyển placeholder ? → %s cho PostgreSQL."""
    return sql.replace('?', '%s') if USE_PG else sql

def get_db():
    if 'db' not in g:
        g.db = _connect()
    return g.db

@app.teardown_appcontext
def close_db(e=None):
    db = g.pop('db', None)
    if db:
        try: db.commit()
        except: pass
        db.close()

def _rows(cursor):
    """Trả list[dict] từ cursor (tương thích cả hai DB)."""
    if cursor.description is None:
        return []
    cols = [d[0] for d in cursor.description]
    return [dict(zip(cols, row)) for row in cursor.fetchall()]

def _one(cursor):
    if cursor.description is None:
        return None
    cols = [d[0] for d in cursor.description]
    row  = cursor.fetchone()
    return dict(zip(cols, row)) if row else None

def _insert(cursor, sql, params=()):
    """Execute INSERT, trả về id dòng mới."""
    if USE_PG:
        cursor.execute(Q(sql + ' RETURNING id'), params)
        return cursor.fetchone()[0]
    else:
        cursor.execute(sql, params)
        return cursor.lastrowid

# ─── Hằng số TKB ──────────────────────────────────────────────────────────────
HOC_KY_OPTIONS = ['Học kỳ 1', 'Học kỳ 2', 'Hè']
DAY_BLOCKS = [
    ('Hai', 4, 12), ('Ba', 13, 21), ('Tư', 22, 30),
    ('Năm', 31, 39), ('Sáu', 40, 48), ('Bảy', 49, 57),
]

# ─── Khởi tạo database ────────────────────────────────────────────────────────
def init_db():
    conn = _connect()
    cur  = conn.cursor()
    if USE_PG:
        cur.execute('''
            CREATE TABLE IF NOT EXISTS namhoc_hocky (
                id      SERIAL PRIMARY KEY,
                nam_hoc TEXT NOT NULL,
                hoc_ky  TEXT NOT NULL,
                UNIQUE(nam_hoc, hoc_ky)
            );
            CREATE TABLE IF NOT EXISTS giaovien (
                id         SERIAL PRIMARY KEY,
                context_id INTEGER NOT NULL REFERENCES namhoc_hocky(id) ON DELETE CASCADE,
                ma  TEXT NOT NULL, ho TEXT DEFAULT '', ten TEXT DEFAULT '', mon TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS tkb_version (
                id           SERIAL PRIMARY KEY,
                context_id   INTEGER NOT NULL REFERENCES namhoc_hocky(id) ON DELETE CASCADE,
                ngay_ap_dung TEXT,
                created_at   TIMESTAMP DEFAULT NOW(),
                is_current   INTEGER DEFAULT 0,
                note         TEXT DEFAULT \'\'
            );
            CREATE TABLE IF NOT EXISTS tkb_entry (
                id         SERIAL PRIMARY KEY,
                version_id INTEGER NOT NULL REFERENCES tkb_version(id) ON DELETE CASCADE,
                lop  TEXT NOT NULL, thu TEXT NOT NULL, tiet INTEGER NOT NULL,
                mon  TEXT DEFAULT \'\', gv TEXT DEFAULT \'\'
            );
            CREATE INDEX IF NOT EXISTS idx_entry_version ON tkb_entry(version_id);
            CREATE INDEX IF NOT EXISTS idx_entry_lop     ON tkb_entry(lop);
            CREATE INDEX IF NOT EXISTS idx_entry_gv      ON tkb_entry(gv);
        ''')
    else:
        cur.executescript('''
            CREATE TABLE IF NOT EXISTS namhoc_hocky (
                id      INTEGER PRIMARY KEY AUTOINCREMENT,
                nam_hoc TEXT NOT NULL, hoc_ky TEXT NOT NULL,
                UNIQUE(nam_hoc, hoc_ky)
            );
            CREATE TABLE IF NOT EXISTS giaovien (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                context_id INTEGER NOT NULL REFERENCES namhoc_hocky(id) ON DELETE CASCADE,
                ma TEXT NOT NULL, ho TEXT DEFAULT '', ten TEXT DEFAULT '', mon TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS tkb_version (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                context_id   INTEGER NOT NULL REFERENCES namhoc_hocky(id) ON DELETE CASCADE,
                ngay_ap_dung TEXT,
                created_at   TEXT DEFAULT (datetime('now','localtime')),
                is_current   INTEGER DEFAULT 0, note TEXT DEFAULT ''
            );
            CREATE TABLE IF NOT EXISTS tkb_entry (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                version_id INTEGER NOT NULL REFERENCES tkb_version(id) ON DELETE CASCADE,
                lop TEXT NOT NULL, thu TEXT NOT NULL, tiet INTEGER NOT NULL,
                mon TEXT DEFAULT '', gv TEXT DEFAULT ''
            );
            CREATE INDEX IF NOT EXISTS idx_entry_version ON tkb_entry(version_id);
            CREATE INDEX IF NOT EXISTS idx_entry_lop     ON tkb_entry(lop);
            CREATE INDEX IF NOT EXISTS idx_entry_gv      ON tkb_entry(gv);
        ''')
    # Seed default contexts
    cur.execute('SELECT COUNT(*) FROM namhoc_hocky')
    count = cur.fetchone()[0]
    if count == 0:
        for nh in ['2024-2025', '2025-2026', '2026-2027']:
            for hk in HOC_KY_OPTIONS:
                try:
                    cur.execute(Q('INSERT INTO namhoc_hocky(nam_hoc,hoc_ky) VALUES(?,?)'), (nh, hk))
                except: pass
    conn.commit()
    conn.close()

# ─── Helpers ──────────────────────────────────────────────────────────────────
def fold_vn(s):
    if not s: return ''
    s = unicodedata.normalize('NFD', s.lower())
    s = re.sub(r'[\u0300-\u036f]', '', s)
    return s.replace('đ', 'd')

def is_k10_11(lop): return bool(re.match(r'^(10|11)', lop))

def parse_excel_schedule(fileobj, filename):
    wb = openpyxl.load_workbook(fileobj, data_only=True)
    result, removed = {}, []
    for sheet_name in ['k12', 'k10-k11']:
        if sheet_name not in wb.sheetnames: continue
        ws = wb[sheet_name]
        classes = {}
        col = 2
        while col <= ws.max_column:
            val = ws.cell(row=3, column=col).value
            if val and str(val).strip():
                classes[col] = str(val).strip(); col += 2
            else: col += 1
        for cls_col, cls_name in classes.items():
            entries = []
            for thu, start, end in DAY_BLOCKS:
                for r in range(start, end + 1):
                    tiet = r - start + 1
                    mon = str(ws.cell(row=r, column=cls_col).value or '').strip()
                    gv  = str(ws.cell(row=r, column=cls_col+1).value or '').strip()
                    if is_k10_11(cls_name) and thu == 'Bảy' and tiet >= 6 and (mon or gv):
                        removed.append({'lop': cls_name, 'tiet': tiet}); mon = gv = ''
                    entries.append({'thu': thu, 'tiet': tiet, 'mon': mon, 'gv': gv})
            result[cls_name] = entries
    return result, removed

def guess_date(name):
    m = re.search(r'(\d{2})(\d{2})(\d{2})(?!\d)', name or '')
    if m:
        dd, mm, yy = m.groups()
        if 1 <= int(dd) <= 31 and 1 <= int(mm) <= 12:
            return f'20{yy}-{mm}-{dd}'
    return date.today().isoformat()

def entries_to_schedule(entries):
    sched = {}
    for e in entries:
        lop = e['lop']
        if lop not in sched: sched[lop] = []
        sched[lop].append({'thu': e['thu'], 'tiet': e['tiet'], 'mon': e.get('mon',''), 'gv': e.get('gv','')})
    return sched

def compute_conflicts(entries):
    slot = {}
    for e in entries:
        gv = (e.get('gv') or '').split('(')[0].strip()
        if not gv: continue
        key = f"{e['thu']}|{e['tiet']}"
        slot.setdefault(key, {}).setdefault(gv, []).append(e['lop'])
    conflicts = []
    for key, by_gv in slot.items():
        thu, tiet_s = key.split('|')
        for gv, lops in by_gv.items():
            uniq = list(dict.fromkeys(lops))
            if len(uniq) >= 2:
                conflicts.append({'gv': gv, 'thu': thu, 'tiet': int(tiet_s), 'lop_list': uniq})
    conflicts.sort(key=lambda x: (['Hai','Ba','Tư','Năm','Sáu','Bảy'].index(x['thu']), x['tiet']))
    return conflicts

def get_current_version_id(cur, context_id):
    cur.execute(Q('SELECT id FROM tkb_version WHERE context_id=? AND is_current=1'), (context_id,))
    row = cur.fetchone()
    if not row: return None
    return row[0] if not USE_PG else row['id']

# ─── Frontend ─────────────────────────────────────────────────────────────────
@app.route('/')
def index(): return render_template('index.html')

# ─── API: Contexts ────────────────────────────────────────────────────────────
@app.route('/api/contexts')
def api_contexts():
    db = get_db(); cur = db.cursor()
    cur.execute('SELECT * FROM namhoc_hocky ORDER BY nam_hoc, hoc_ky')
    return jsonify(_rows(cur))

@app.route('/api/contexts', methods=['POST'])
def api_create_context():
    data = request.get_json()
    nh = (data.get('nam_hoc') or '').strip()
    hk = (data.get('hoc_ky')  or '').strip()
    if not nh or not hk: return jsonify({'error': 'Thiếu dữ liệu'}), 400
    db = get_db(); cur = db.cursor()
    try:
        new_id = _insert(cur, 'INSERT INTO namhoc_hocky(nam_hoc,hoc_ky) VALUES(?,?)', (nh, hk))
        db.commit()
        return jsonify({'id': new_id, 'nam_hoc': nh, 'hoc_ky': hk})
    except Exception:
        db.rollback()
        cur.execute(Q('SELECT id FROM namhoc_hocky WHERE nam_hoc=? AND hoc_ky=?'), (nh, hk))
        row = _one(cur)
        return jsonify({'id': row['id'], 'nam_hoc': nh, 'hoc_ky': hk})

# ─── API: Giáo viên ───────────────────────────────────────────────────────────
@app.route('/api/giaovien/<int:ctx_id>')
def api_list_gv(ctx_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT * FROM giaovien WHERE context_id=? ORDER BY id'), (ctx_id,))
    return jsonify(_rows(cur))

@app.route('/api/giaovien/<int:ctx_id>', methods=['POST'])
def api_add_gv(ctx_id):
    d = request.get_json(); db = get_db(); cur = db.cursor()
    new_id = _insert(cur, 'INSERT INTO giaovien(context_id,ma,ho,ten,mon) VALUES(?,?,?,?,?)',
                     (ctx_id, d.get('ma',''), d.get('ho',''), d.get('ten',''), d.get('mon','')))
    db.commit()
    return jsonify({'id': new_id})

@app.route('/api/giaovien/item/<int:gv_id>', methods=['PUT'])
def api_update_gv(gv_id):
    d = request.get_json(); db = get_db(); cur = db.cursor()
    cur.execute(Q('UPDATE giaovien SET ma=?,ho=?,ten=?,mon=? WHERE id=?'),
                (d.get('ma',''), d.get('ho',''), d.get('ten',''), d.get('mon',''), gv_id))
    db.commit(); return jsonify({'ok': True})

@app.route('/api/giaovien/item/<int:gv_id>', methods=['DELETE'])
def api_delete_gv(gv_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('DELETE FROM giaovien WHERE id=?'), (gv_id,))
    db.commit(); return jsonify({'ok': True})

@app.route('/api/giaovien/<int:ctx_id>/import', methods=['POST'])
def api_import_gv(ctx_id):
    f = request.files.get('file')
    if not f: return jsonify({'error': 'Không có file'}), 400
    replace = request.form.get('replace', 'true').lower() == 'true'
    try:
        ext = os.path.splitext(f.filename)[1].lower()
        rows = []
        if ext == '.xlsx':
            wb = openpyxl.load_workbook(f, data_only=True)
            ws = wb.active
            for r in ws.iter_rows(values_only=True):
                rows.append([c if c is not None else '' for c in r])
        else:
            import xlrd
            wb_x = xlrd.open_workbook(file_contents=f.read())
            ws = wb_x.sheet_by_index(0)
            for r in range(ws.nrows):
                rows.append([ws.cell_value(r, c) for c in range(ws.ncols)])

        # Tìm anchor TT (cột có dãy 1,2,3...)
        tt_col, data_start = -1, -1
        for ri in range(min(len(rows), 20)):
            for ci in range(20):
                if ri + 2 < len(rows):
                    v0 = str(rows[ri][ci] if ci < len(rows[ri]) else '').strip()
                    v1 = str(rows[ri+1][ci] if ci < len(rows[ri+1]) else '').strip()
                    v2 = str(rows[ri+2][ci] if ci < len(rows[ri+2]) else '').strip()
                    if v0 in ('1','1.0') and v1 in ('2','2.0') and v2 in ('3','3.0'):
                        tt_col = ci; data_start = ri; break
            if tt_col >= 0: break
        if tt_col < 0: tt_col = 0; data_start = 5
        col_ma, col_ho, col_ten, col_mon = tt_col+1, tt_col+2, tt_col+3, tt_col+4

        parsed, blank = [], 0
        for r in rows[data_start:]:
            ma = str(r[col_ma] if col_ma < len(r) else '').strip()
            if not ma:
                blank += 1
                if blank >= 3: break
                continue
            blank = 0
            parsed.append({'ma': ma,
                           'ho':  str(r[col_ho]  if col_ho  < len(r) else '').strip(),
                           'ten': str(r[col_ten] if col_ten < len(r) else '').strip(),
                           'mon': str(r[col_mon] if col_mon < len(r) else '').strip()})

        db = get_db(); cur = db.cursor()
        if replace:
            cur.execute(Q('DELETE FROM giaovien WHERE context_id=?'), (ctx_id,))
        updated = added = 0
        for p in parsed:
            if not replace:
                cur.execute(Q('SELECT id FROM giaovien WHERE context_id=? AND ma=?'), (ctx_id, p['ma']))
                ex = _one(cur)
                if ex:
                    cur.execute(Q('UPDATE giaovien SET ho=?,ten=?,mon=? WHERE id=?'),
                                (p['ho'], p['ten'], p['mon'], ex['id']))
                    updated += 1; continue
            _insert(cur, 'INSERT INTO giaovien(context_id,ma,ho,ten,mon) VALUES(?,?,?,?,?)',
                    (ctx_id, p['ma'], p['ho'], p['ten'], p['mon']))
            added += 1
        db.commit()
        return jsonify({'parsed': len(parsed), 'updated': updated, 'added': added,
                        'sample': parsed[0] if parsed else None})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

# ─── API: TKB ─────────────────────────────────────────────────────────────────
@app.route('/api/tkb/<int:ctx_id>/current')
def api_tkb_current(ctx_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT * FROM tkb_version WHERE context_id=? AND is_current=1'), (ctx_id,))
    ver = _one(cur)
    if not ver: return jsonify({'version': None, 'schedule': {}, 'classes': []})
    cur.execute(Q('SELECT * FROM tkb_entry WHERE version_id=?'), (ver['id'],))
    sched = entries_to_schedule(_rows(cur))
    return jsonify({'version': ver, 'schedule': sched, 'classes': sorted(sched.keys())})

@app.route('/api/tkb/<int:ctx_id>/history')
def api_tkb_history(ctx_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT id,ngay_ap_dung,created_at,is_current,note FROM tkb_version WHERE context_id=? ORDER BY id DESC'), (ctx_id,))
    versions = _rows(cur)
    result = []
    for v in versions:
        cur.execute(Q('SELECT COUNT(DISTINCT lop) FROM tkb_entry WHERE version_id=?'), (v['id'],))
        count = cur.fetchone()[0]
        result.append({**v, 'num_lop': count})
    return jsonify(result)

@app.route('/api/tkb/<int:ctx_id>/upload', methods=['POST'])
def api_tkb_upload(ctx_id):
    f = request.files.get('file')
    if not f: return jsonify({'error': 'Không có file'}), 400
    try:
        new_sched, removed = parse_excel_schedule(f.stream, f.filename)
        if not new_sched: return jsonify({'error': 'Không tìm thấy sheet k12 hoặc k10-k11'}), 400
        db = get_db(); cur = db.cursor()
        cur.execute(Q('SELECT id FROM tkb_version WHERE context_id=? AND is_current=1'), (ctx_id,))
        ver = _one(cur)
        old_sched = {}
        if ver:
            cur.execute(Q('SELECT * FROM tkb_entry WHERE version_id=?'), (ver['id'],))
            old_sched = entries_to_schedule(_rows(cur))
        diff = []
        for lop, entries in new_sched.items():
            old_map = {(e['thu'], e['tiet']): e for e in old_sched.get(lop, [])}
            for e in entries:
                old = old_map.get((e['thu'], e['tiet']))
                om, og = (old['mon'], old['gv']) if old else ('', '')
                if e['mon'] != om or e['gv'] != og:
                    diff.append({'lop': lop, 'thu': e['thu'], 'tiet': e['tiet'],
                                 'mon_cu': om, 'gv_cu': og, 'mon_moi': e['mon'], 'gv_moi': e['gv']})
        return jsonify({'schedule': new_sched, 'classes': sorted(new_sched.keys()),
                        'diff': diff, 'num_diff': len(diff), 'removed_t7': removed,
                        'guess_date': guess_date(f.filename)})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/tkb/<int:ctx_id>/confirm', methods=['POST'])
def api_tkb_confirm(ctx_id):
    data = request.get_json()
    schedule = data.get('schedule', {})
    ngay     = data.get('ngay_ap_dung', date.today().isoformat())
    if not schedule: return jsonify({'error': 'Không có dữ liệu'}), 400
    db = get_db(); cur = db.cursor()
    cur.execute(Q('UPDATE tkb_version SET is_current=0 WHERE context_id=?'), (ctx_id,))
    ver_id = _insert(cur, 'INSERT INTO tkb_version(context_id,ngay_ap_dung,is_current,note) VALUES(?,?,1,?)',
                     (ctx_id, ngay, data.get('note', '')))
    batch = [(ver_id, lop, e['thu'], e['tiet'], e.get('mon',''), e.get('gv',''))
             for lop, entries in schedule.items()
             for e in entries if e.get('mon') or e.get('gv')]
    sql = Q('INSERT INTO tkb_entry(version_id,lop,thu,tiet,mon,gv) VALUES(?,?,?,?,?,?)')
    cur.executemany(sql, batch)
    db.commit()
    return jsonify({'ok': True, 'version_id': ver_id})

@app.route('/api/tkb/version/<int:ver_id>/restore', methods=['POST'])
def api_tkb_restore(ver_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT context_id FROM tkb_version WHERE id=?'), (ver_id,))
    ver = _one(cur)
    if not ver: return jsonify({'error': 'Không tìm thấy'}), 404
    cur.execute(Q('UPDATE tkb_version SET is_current=0 WHERE context_id=?'), (ver['context_id'],))
    cur.execute(Q('UPDATE tkb_version SET is_current=1 WHERE id=?'), (ver_id,))
    db.commit()
    return jsonify({'ok': True})

@app.route('/api/tkb/version/<int:ver_id>/export')
def api_tkb_export(ver_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT * FROM tkb_version WHERE id=?'), (ver_id,))
    ver = _one(cur)
    if not ver: return jsonify({'error': 'Không tìm thấy'}), 404
    cur.execute(Q('SELECT * FROM tkb_entry WHERE version_id=?'), (ver_id,))
    sched = entries_to_schedule(_rows(cur))
    classes = sorted(sched.keys())
    wb = openpyxl.Workbook(); ws = wb.active; ws.title = 'TKB'
    ws.cell(1, 1, 'TRƯỜNG THCS & THPT NGUYỄN KHUYẾN')
    ws.cell(2, 1, f"Ngày áp dụng: {ver.get('ngay_ap_dung','')}")
    for ci, cls in enumerate(classes):
        ws.cell(3, 2+ci*2, cls); ws.cell(3, 3+ci*2, 'GV')
    for ci, cls in enumerate(classes):
        by_key = {(e['thu'], e['tiet']): e for e in sched.get(cls, [])}
        for thu, start, end in DAY_BLOCKS:
            for r in range(start, end+1):
                e = by_key.get((thu, r-start+1))
                ws.cell(r, 2+ci*2, e['mon'] if e else ''); ws.cell(r, 3+ci*2, e['gv'] if e else '')
            ws.cell(end, 1, thu)
    buf = io.BytesIO(); wb.save(buf); buf.seek(0)
    return send_file(buf, download_name=f"TKB_{ver.get('ngay_ap_dung','export')}.xlsx", as_attachment=True,
                     mimetype='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')

# ─── API: Tra cứu ─────────────────────────────────────────────────────────────
@app.route('/api/tracuu/lop/<int:ctx_id>/<path:lop>')
def api_tracuu_lop(ctx_id, lop):
    db = get_db(); cur = db.cursor()
    ver_id = get_current_version_id(cur, ctx_id)
    if not ver_id: return jsonify({'lop': lop, 'entries': []})
    cur.execute(Q('SELECT thu,tiet,mon,gv FROM tkb_entry WHERE version_id=? AND lop=? ORDER BY thu,tiet'),
                (ver_id, lop))
    return jsonify({'lop': lop, 'entries': _rows(cur)})

@app.route('/api/tracuu/gv/<int:ctx_id>/<path:ma>')
def api_tracuu_gv(ctx_id, ma):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT ma,ho,ten,mon FROM giaovien WHERE context_id=? AND ma=?'), (ctx_id, ma))
    info = _one(cur)
    ver_id = get_current_version_id(cur, ctx_id)
    entries = []
    if ver_id:
        cur.execute(Q('SELECT lop,thu,tiet,mon,gv FROM tkb_entry WHERE version_id=? AND gv LIKE ? ORDER BY thu,tiet'),
                    (ver_id, f'{ma}%'))
        entries = [e for e in _rows(cur) if e['gv'].split('(')[0].strip() == ma]
    return jsonify({'ma': ma, 'info': info, 'entries': entries, 'total': len(entries)})

@app.route('/api/tracuu/search_gv/<int:ctx_id>')
def api_search_gv(ctx_id):
    q = (request.args.get('q') or '').strip()
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT id,ma,ho,ten,mon FROM giaovien WHERE context_id=? ORDER BY ho,ten'), (ctx_id,))
    all_gv = _rows(cur)
    if not q: return jsonify(all_gv[:50])
    fq = fold_vn(q)
    return jsonify([g for g in all_gv
                    if fq in fold_vn(g['ma']) or fq in fold_vn(g['ho']+' '+g['ten']) or fq in fold_vn(g['mon'])][:30])

# ─── API: Thống kê ────────────────────────────────────────────────────────────
@app.route('/api/thongke/gv/<int:ctx_id>')
def api_thongke_gv(ctx_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT * FROM giaovien WHERE context_id=? ORDER BY ho,ten'), (ctx_id,))
    gv_list = _rows(cur)
    ver_id = get_current_version_id(cur, ctx_id)
    counts = {}
    if ver_id:
        cur.execute(Q("SELECT gv, COUNT(*) as cnt FROM tkb_entry WHERE version_id=? AND gv!='' GROUP BY gv"), (ver_id,))
        for row in _rows(cur):
            ma = row['gv'].split('(')[0].strip()
            counts[ma] = counts.get(ma, 0) + row['cnt']
    return jsonify([{**g, 'total': counts.get(g['ma'], 0)} for g in gv_list])

@app.route('/api/thongke/lop/<int:ctx_id>')
def api_thongke_lop(ctx_id):
    db = get_db(); cur = db.cursor()
    ver_id = get_current_version_id(cur, ctx_id)
    if not ver_id: return jsonify({'subjects': [], 'rows': []})
    cur.execute(Q("SELECT lop,mon,COUNT(*) as cnt FROM tkb_entry WHERE version_id=? AND mon!='' GROUP BY lop,mon"), (ver_id,))
    rows = _rows(cur)
    subjects = sorted({r['mon'] for r in rows})
    classes  = sorted({r['lop'] for r in rows})
    result = []
    for lop in classes:
        by_s = {r['mon']: r['cnt'] for r in rows if r['lop'] == lop}
        result.append({'lop': lop, 'by_subject': by_s, 'total': sum(by_s.values()), 'num_subj': len(by_s)})
    return jsonify({'subjects': subjects, 'rows': result})

@app.route('/api/thongke/monkhoi/<int:ctx_id>')
def api_thongke_monkhoi(ctx_id):
    db = get_db(); cur = db.cursor()
    cur.execute(Q('SELECT ma,ho,ten,mon FROM giaovien WHERE context_id=?'), (ctx_id,))
    gv_list = _rows(cur)
    ver_id  = get_current_version_id(cur, ctx_id)
    by_mon = {}
    for g in gv_list:
        mon = g['mon'].strip()
        if not mon: continue
        by_mon.setdefault(mon, []).append({'ma': g['ma'], 'name': f"{g['ho']} {g['ten']}".strip() or g['ma']})
    gv_lop = {}
    if ver_id:
        cur.execute(Q("SELECT gv,lop FROM tkb_entry WHERE version_id=? AND gv!=''"), (ver_id,))
        for row in _rows(cur):
            ma = row['gv'].split('(')[0].strip()
            gv_lop.setdefault(ma, set()).add(row['lop'])
    def get_khoi(lop):
        m = re.match(r'^(\d{2})', lop); return m.group(1) if m else '?'
    all_khois = sorted({get_khoi(l) for lops in gv_lop.values() for l in lops})
    subjects  = sorted(by_mon.keys())
    result = {}
    for mon, gvs in by_mon.items():
        by_k = {}
        for khoi in all_khois:
            in_k = [g['name'] for g in gvs if any(get_khoi(l)==khoi for l in gv_lop.get(g['ma'], set()))]
            if in_k: by_k[khoi] = in_k
        result[mon] = {'total': len(gvs), 'all': [g['name'] for g in gvs], 'by_khoi': by_k}
    return jsonify({'subjects': subjects, 'khois': all_khois, 'data': result})

# ─── API: Trùng lịch ──────────────────────────────────────────────────────────
@app.route('/api/trunglich/<int:ctx_id>')
def api_trunglich(ctx_id):
    db = get_db(); cur = db.cursor()
    ver_id = get_current_version_id(cur, ctx_id)
    if not ver_id: return jsonify([])
    cur.execute(Q("SELECT lop,thu,tiet,mon,gv FROM tkb_entry WHERE version_id=? AND gv!=''"), (ver_id,))
    conflicts = compute_conflicts(_rows(cur))
    cur.execute(Q('SELECT ma,ho,ten FROM giaovien WHERE context_id=?'), (ctx_id,))
    gv_map = {g['ma']: g for g in _rows(cur)}
    for c in conflicts:
        info = gv_map.get(c['gv'])
        c['ho_ten'] = f"{info['ho']} {info['ten']}".strip() if info else ''
    return jsonify(conflicts)

if __name__ == '__main__':
    init_db()
    app.run(debug=True, port=5000)
