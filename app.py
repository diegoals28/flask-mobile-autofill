from flask import Flask, render_template, request, redirect, url_for, jsonify, flash
import os
import csv
import io
import requests
from datetime import datetime, date

app = Flask(__name__)
app.secret_key = os.environ.get('SECRET_KEY', 'change-me-in-production')

# --- Participants API config ---
# Set both to the upstream bookings API. The repo ships with placeholder values
# so the app is import-safe; swap them in `.env` for any real deployment.
PARTICIPANTS_API = os.environ.get(
    'PARTICIPANTS_API',
    'https://your-bookings-api.example.com/api/participants',
)
API_KEY = os.environ.get('PARTICIPANTS_API_KEY', '')

# Sample tour catalog. Each key is the upstream activity_id; the value carries
# the display label, language, and icon used in the mobile UI.
# Replace with your own catalog (or load from the API on boot).
TOURS = {
    '100001': {'name': 'tour A',          'lang': 'ESP', 'icon': '🏛️'},
    '100002': {'name': 'tour B',          'lang': 'ESP', 'icon': '⚔️'},
    '100003': {'name': 'tour C kids',     'lang': 'ESP', 'icon': '🏛️'},
    '100004': {'name': 'tour A (English)', 'lang': 'ENG', 'icon': '🏛️'},
    '100005': {'name': 'tour B (English)', 'lang': 'ENG', 'icon': '⚔️'},
}

# Tours hidden from mobile UI and bookmarklet (still usable by Chrome extension).
MOBILE_HIDDEN = set()


def visible_tours():
    return {k: v for k, v in TOURS.items() if k not in MOBILE_HIDDEN}

# --- Database setup: PostgreSQL (Railway) or SQLite (local) ---
DATABASE_URL = os.environ.get('DATABASE_URL', '')
USE_PG = DATABASE_URL.startswith('postgresql')

if USE_PG:
    import psycopg2
    import psycopg2.extras
else:
    import sqlite3


def get_db():
    if USE_PG:
        conn = psycopg2.connect(DATABASE_URL)
        conn.autocommit = False
        return conn
    else:
        db_path = os.path.join(os.path.dirname(__file__), 'autofill.db')
        conn = sqlite3.connect(db_path)
        conn.row_factory = sqlite3.Row
        return conn


def db_execute(conn, query, params=None):
    if USE_PG:
        query = query.replace('?', '%s')
        cur = conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor)
    else:
        cur = conn.cursor()
    cur.execute(query, params or [])
    return cur


def db_fetchall(conn, query, params=None):
    cur = db_execute(conn, query, params)
    rows = cur.fetchall()
    cur.close()
    return rows


def db_fetchone(conn, query, params=None):
    cur = db_execute(conn, query, params)
    row = cur.fetchone()
    cur.close()
    return row


def init_db():
    conn = get_db()
    if USE_PG:
        cur = conn.cursor()
        cur.execute('''
            CREATE TABLE IF NOT EXISTS groups_ (
                id SERIAL PRIMARY KEY,
                tag TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        ''')
        cur.execute('''
            CREATE TABLE IF NOT EXISTS participants (
                id SERIAL PRIMARY KEY,
                group_id INTEGER NOT NULL REFERENCES groups_(id) ON DELETE CASCADE,
                nombre TEXT NOT NULL,
                apellido TEXT NOT NULL,
                ticket_type TEXT,
                categoria TEXT DEFAULT 'adulto'
            )
        ''')
        # Migration: add categoria column
        try:
            cur.execute("ALTER TABLE participants ADD COLUMN categoria TEXT DEFAULT 'adulto'")
        except Exception:
            conn.rollback()
        conn.commit()
        cur.close()
    else:
        conn.executescript('''
            CREATE TABLE IF NOT EXISTS groups_ (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                tag TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE IF NOT EXISTS participants (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                group_id INTEGER NOT NULL REFERENCES groups_(id) ON DELETE CASCADE,
                nombre TEXT NOT NULL,
                apellido TEXT NOT NULL,
                ticket_type TEXT,
                categoria TEXT DEFAULT 'adulto'
            );
        ''')
        conn.commit()
    conn.close()


init_db()

# --- Server-side selection for inline bookmarklet (Brave compatibility) ---
_current_selection = {'mode': None, 'tour_id': None, 'date': None, 'time': None, 'group_id': None}


# --- CORS for bookmarklet ---
@app.after_request
def add_cors(response):
    response.headers['Access-Control-Allow-Origin'] = '*'
    response.headers['Access-Control-Allow-Headers'] = 'Content-Type'
    return response


# --- Classify booked_title from API to Colosseo category ---
def clasificar_booked_title(title):
    if not title:
        return 'adulto'
    t = title.lower()
    # Guide
    if any(w in t for w in ('guide', 'guia', 'guía', 'guida', 'tesserino', 'group leader')):
        return 'guia'
    # Free / Under 18 / Children / Infants
    if any(w in t for w in ('free', 'gratuit', 'gratis')):
        return 'gratuito'
    # Age-based: children and infants are gratuito
    if any(w in t for w in ('child', 'infant', 'niño', 'bambino')):
        return 'gratuito'
    # "0 a 5", "6 a 17", "4 a 17", "0 to 5", "3 to 17", "6 to 17", "13 to 17"
    import re
    age_match = re.search(r'(\d+)\s*(?:a|to)\s*(\d+)', t)
    if age_match:
        max_age = int(age_match.group(2))
        if max_age <= 17:
            return 'gratuito'
    # Reduced / EU youth
    if any(w in t for w in ('reduced', 'ridott', 'riduz', '18 - 24', '18-24', 'sólo ue', 'solo ue', 'eu only')):
        return 'ridotto'
    return 'adulto'


# --- Fetch participants from external API ---
def fetch_participants(activity_id, date_str, start_time=None):
    """Fetch participants from the booking API, handling pagination."""
    all_participants = []
    page = 1
    while True:
        resp = requests.get(PARTICIPANTS_API, headers={'x-api-key': API_KEY}, params={
            'activity_id': activity_id,
            'date': date_str,
            'page': page,
            'pageSize': 200,
        }, timeout=15)
        data = resp.json()
        if not data.get('success') or not data.get('data'):
            break
        all_participants.extend(data['data'])
        if page >= data.get('totalPages', 1):
            break
        page += 1

    # Filter by start_time if specified
    if start_time:
        all_participants = [p for p in all_participants
                           if p.get('activity_bookings', {}).get('start_time') == start_time]

    # Convert to autofill format
    result = []
    for p in all_participants:
        result.append({
            'nombre': (p.get('passenger_first_name') or '').strip(),
            'apellido': (p.get('passenger_last_name') or '').strip(),
            'ticket_type': p.get('booked_title', ''),
            'categoria': clasificar_booked_title(p.get('booked_title', '')),
            'booking_code': p.get('activity_bookings', {}).get('product_confirmation_code', ''),
        })
    return result


# --- Admin: list groups ---
@app.route('/')
def index():
    conn = get_db()
    groups = db_fetchall(conn, '''
        SELECT g.id, g.tag, g.created_at,
               COUNT(p.id) as num_participants
        FROM groups_ g
        LEFT JOIN participants p ON p.group_id = g.id
        GROUP BY g.id, g.tag, g.created_at
        ORDER BY g.created_at DESC
    ''')
    conn.close()
    return render_template('index.html', groups=groups)


# --- Admin: upload CSV ---
@app.route('/upload', methods=['POST'])
def upload():
    tag = request.form.get('tag', '').strip()
    file = request.files.get('file')

    if not tag:
        flash('Debes ingresar un nombre/tag para el grupo.', 'error')
        return redirect(url_for('index'))
    if not file or not file.filename:
        flash('Debes seleccionar un archivo CSV.', 'error')
        return redirect(url_for('index'))

    text = file.read().decode('utf-8-sig')
    rows = parse_csv(text)

    if not rows:
        flash('No se encontraron participantes en el CSV.', 'error')
        return redirect(url_for('index'))

    conn = get_db()
    cur = db_execute(conn, 'INSERT INTO groups_ (tag) VALUES (?)', [tag])
    if USE_PG:
        cur.execute('SELECT lastval()')
        group_id = cur.fetchone()['lastval']
    else:
        group_id = cur.lastrowid
    cur.close()

    for r in rows:
        db_execute(conn, '''
            INSERT INTO participants (group_id, nombre, apellido, ticket_type, categoria)
            VALUES (?, ?, ?, ?, ?)
        ''', [group_id, r['nombre'], r['apellido'], r.get('ticket_type', ''), r.get('categoria', 'adulto')])

    conn.commit()
    conn.close()

    flash(f'Grupo "{tag}" creado con {len(rows)} participantes.', 'success')
    return redirect(url_for('index'))


# --- Admin: view group detail ---
@app.route('/group/<int:group_id>')
def group_detail(group_id):
    conn = get_db()
    group = db_fetchone(conn, 'SELECT * FROM groups_ WHERE id = ?', [group_id])
    if not group:
        conn.close()
        flash('Grupo no encontrado.', 'error')
        return redirect(url_for('index'))
    participants = db_fetchall(conn,
        'SELECT * FROM participants WHERE group_id = ? ORDER BY id', [group_id])
    conn.close()
    return render_template('group_detail.html', group=group, participants=participants)


# --- Admin: delete group ---
@app.route('/group/<int:group_id>/delete', methods=['POST'])
def delete_group(group_id):
    conn = get_db()
    db_execute(conn, 'DELETE FROM participants WHERE group_id = ?', [group_id])
    db_execute(conn, 'DELETE FROM groups_ WHERE id = ?', [group_id])
    conn.commit()
    conn.close()
    flash('Grupo eliminado.', 'success')
    return redirect(url_for('index'))


# --- API: get participants for a CSV group ---
@app.route('/api/group/<int:group_id>')
def api_group(group_id):
    conn = get_db()
    participants = db_fetchall(conn,
        'SELECT nombre, apellido, ticket_type, categoria FROM participants WHERE group_id = ? ORDER BY id',
        [group_id])
    conn.close()
    data = [dict(p) for p in participants]
    return jsonify(data)


# --- API: list all CSV groups ---
@app.route('/api/groups')
def api_groups():
    conn = get_db()
    groups = db_fetchall(conn, '''
        SELECT g.id, g.tag, COUNT(p.id) as num_participants
        FROM groups_ g
        LEFT JOIN participants p ON p.group_id = g.id
        GROUP BY g.id, g.tag
        ORDER BY g.created_at DESC
    ''')
    conn.close()
    return jsonify([dict(g) for g in groups])


# --- API: list tours ---
@app.route('/api/tours')
def api_tours():
    return jsonify(visible_tours())


# --- API: get available time slots for a tour + date ---
@app.route('/api/tour/<activity_id>/slots')
def api_tour_slots(activity_id):
    date_str = request.args.get('date')
    if not date_str:
        return jsonify({'error': 'date parameter required'}), 400

    try:
        participants = fetch_participants(activity_id, date_str)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

    # Group by start_time
    slots = {}
    for p in participants:
        # We need to get start_time from the raw API, but we already processed it
        pass

    # Re-fetch raw to get time slots
    resp = requests.get(PARTICIPANTS_API, headers={'x-api-key': API_KEY}, params={
        'activity_id': activity_id,
        'date': date_str,
        'pageSize': 200,
    }, timeout=15)
    data = resp.json()

    slots = {}
    if data.get('success') and data.get('data'):
        for p in data['data']:
            st = p.get('activity_bookings', {}).get('start_time', '?')
            if st not in slots:
                slots[st] = {'start_time': st, 'count': 0, 'rate_title': p.get('activity_bookings', {}).get('rate_title', '')}
            slots[st]['count'] += 1

    return jsonify(sorted(slots.values(), key=lambda s: s['start_time']))


# --- API: get participants for a tour + date + time ---
@app.route('/api/tour/<activity_id>/participants')
def api_tour_participants(activity_id):
    date_str = request.args.get('date')
    start_time = request.args.get('time')
    if not date_str:
        return jsonify({'error': 'date parameter required'}), 400

    try:
        participants = fetch_participants(activity_id, date_str, start_time)
    except Exception as e:
        return jsonify({'error': str(e)}), 500

    return jsonify(participants)


# --- API: save current selection (for inline bookmarklet) ---
@app.route('/api/select', methods=['POST'])
def api_select():
    data = request.json or {}
    _current_selection.update(data)
    return jsonify({'ok': True})


# --- API: get participants for current selection ---
@app.route('/api/selected')
def api_selected():
    mode = _current_selection.get('mode')
    if mode == 'tour':
        try:
            participants = fetch_participants(
                _current_selection['tour_id'],
                _current_selection['date'],
                _current_selection.get('time')
            )
            return jsonify(participants)
        except Exception as e:
            return jsonify({'error': str(e)}), 500
    elif mode == 'csv':
        conn = get_db()
        participants = db_fetchall(conn,
            'SELECT nombre, apellido, ticket_type, categoria FROM participants WHERE group_id = ? ORDER BY id',
            [_current_selection['group_id']])
        conn.close()
        return jsonify([dict(p) for p in participants])
    return jsonify([])


# --- Mobile page ---
@app.route('/mobile')
def mobile():
    return render_template('mobile.html', tours=visible_tours())


# --- Bookmarklet JS ---
@app.route('/bookmarklet.js')
def bookmarklet_js():
    base_url = request.url_root.rstrip('/')
    return app.response_class(
        render_template('bookmarklet.js', base_url=base_url),
        mimetype='application/javascript'
    )


# --- CSV parser ---
def parse_csv(text):
    lines = text.strip().split('\n')
    if not lines:
        return []

    first_line = lines[0]
    sep = ';' if ';' in first_line and ',' not in first_line else ','

    reader = csv.reader(io.StringIO(text), delimiter=sep)
    all_rows = list(reader)

    if not all_rows:
        return []

    header = all_rows[0]
    h0 = (header[0] or '').lower() if header else ''
    h1 = (header[1] or '').lower() if len(header) > 1 else ''
    start = 0
    if 'nombre' in h0 or 'first' in h0 or 'name' in h0 or 'apellido' in h1 or 'last' in h1:
        start = 1

    result = []
    for row in all_rows[start:]:
        if len(row) >= 2 and (row[0].strip() or row[1].strip()):
            ticket_type = row[2].strip() if len(row) > 2 else ''
            result.append({
                'nombre': row[0].strip(),
                'apellido': row[1].strip(),
                'ticket_type': ticket_type,
                'categoria': clasificar_ticket_type(ticket_type)
            })
    return result


def clasificar_ticket_type(tipo):
    if not tipo:
        return 'adulto'
    t = tipo.lower()
    if any(w in t for w in ('guide', 'guia', 'guía', 'guida', 'tesserino', 'group leader')):
        return 'guia'
    if any(w in t for w in ('free', 'gratuit', 'gratis', 'under 18', 'under18')):
        return 'gratuito'
    if any(w in t for w in ('reduced', 'ridott', 'riduz')):
        return 'ridotto'
    return 'adulto'


if __name__ == '__main__':
    app.run(debug=True, port=5001)
