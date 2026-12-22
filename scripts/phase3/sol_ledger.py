"""Single purchase per canonical prompt. Amounts are integer microdollars."""
import hashlib
import json
import sqlite3
from contextlib import closing
import threading
import time
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.error import HTTPError

MODEL = 'gpt-6.2-sol'
LIMIT = 4_800_000
ENDPOINT = 'https://api.openai.com/v1/chat/completions'


class Ledger:
    def __init__(self, directory: Path, key=None):
        self.path = directory / 'requests.sqlite'
        self.key = key
        self.lock = threading.Lock()
        self.failed = threading.Event()
        self.next_start = 0.0
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, cost INTEGER, result TEXT)')

    def stats(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            return db.execute('SELECT count(*), count(result), coalesce(sum(cost),0) FROM calls').fetchone()

    def request(self, system, prompt, *, planner=False):
        cap = 512 if planner else 800
        body = dict(model=MODEL, messages=[dict(role='system', content=system), dict(role='user', content=prompt)],
                    max_completion_tokens=cap, reasoning_effort='low', store=False)
        if planner:
            body['response_format'] = {'type':'json_object'}
        raw = json.dumps(body, ensure_ascii=False, sort_keys=True).encode()
        code = hashlib.sha256(raw).hexdigest()
        # One token per UTF-8 byte with room for framing, no cache discount assumed.
        reserve = (len(raw)+512)*2 + cap*10
        if len(raw)>16000:
            raise ValueError('Oversize prompt')
        with self.lock, closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT result FROM calls WHERE id=?', (code,)).fetchone()
            if row:
                if row[0] is None:
                    raise RuntimeError('Pending call, no retry: '+code)
                return json.loads(row[0])
            if not self.key or self.failed.is_set():
                raise RuntimeError('Offline or stopped')
            cost = db.execute('SELECT coalesce(sum(cost),0) FROM calls').fetchone()[0]
            if cost + reserve > LIMIT:
                self.failed.set()
                raise RuntimeError('Budget stop')
            time.sleep(max(0, self.next_start-time.monotonic()))
            self.next_start = time.monotonic()+0.85
            db.execute('INSERT INTO calls VALUES (?,?,NULL)', (code,reserve))
        req = Request(ENDPOINT, data=raw, headers={'Authorization':'Bearer '+self.key,'Content-Type':'application/json'})
        start = time.monotonic()
        try:
            with urlopen(req,timeout=120) as resp:
                reply = json.load(resp)
            usage = reply['usage']
            inp, out = usage['prompt_tokens'], usage['completion_tokens']
            choice = reply['choices'][0]
            item = dict(id=code, text=choice['message']['content'], finish=choice['finish_reason'],
                        model=reply['model'], prompt_tokens=inp, output_tokens=out,
                        elapsed_seconds=round(time.monotonic()-start,3))
            charge = inp*2 + out*10
            if not (0 < charge <= reserve and out <= cap and inp > 0):
                raise RuntimeError('Unexpected usage')
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute('UPDATE calls SET result=?, cost=? WHERE id=?',(json.dumps(item),charge,code))
            return item
        except HTTPError as exc:
            self.failed.set()
            raise RuntimeError(f'HTTP {exc.code}, stopped without resubmission') from None
        except BaseException:
            self.failed.set()
            raise

