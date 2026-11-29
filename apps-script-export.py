"""Export the local private roster for one-time import into the owner's Drive."""
import base64
import json
import sqlite3
from pathlib import Path

private = Path(__file__).resolve().parent / 'private'
config = json.loads((private / 'config.json').read_text(encoding='utf-8-sig'))
students = []
with sqlite3.connect(private / 'attendance.sqlite3') as conn:
    conn.row_factory = sqlite3.Row
    conn.execute('BEGIN')
    for student in config['students']:
        sid = student['id']
        contact = conn.execute('SELECT email,subject FROM contacts WHERE sid=?', (sid,)).fetchone()
        record = {'id': sid, **(dict(contact) if contact else {'email': '', 'subject': ''})}
        row = conn.execute('SELECT * FROM timetable WHERE sid=?', (sid,)).fetchone()
        if row:
            record['schedule'] = {key: row[key] for key in ('starts','ends','updated')}
            record['schedule']['slots'] = json.loads(row['slots'])
            if row['pdf']:
                record['schedule']['pdf'] = base64.b64encode(row['pdf']).decode('ascii')
        students.append(record)
(private / 'apps-script-import.json').write_text(json.dumps({'config': config,'students': students},ensure_ascii=False),encoding='utf-8')
