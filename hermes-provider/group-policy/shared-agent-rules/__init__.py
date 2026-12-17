"""One canonical rules file, frozen per session through Hermes' public plugin API."""
from hashlib import sha256
from pathlib import Path

RULES_PATH = Path(__file__).resolve().parent.parent / 'AGENTS.md'
SECTION_ID = '00-shared-agent-rules.policy'
# Leave room for Hermes' framing inside its 8,000-character aggregate budget.
MAX_CHARS = 7500


class RulesPolicy:
    def __init__(self, path):
        self.path = Path(path)
        self.rendered = {}

    def read(self):
        data = self.path.read_bytes()
        if len(data) > MAX_CHARS * 4:
            raise ValueError('файл превышает допустимый размер')
        text = data.decode('utf-8-sig').replace('\r\n', '\n').strip()
        if not text:
            raise ValueError('файл пуст')
        if '<!-- hermes-plugin-sections:' in text:
            raise ValueError('файл содержит служебный маркер Hermes')
        digest = sha256(text.encode('utf-8')).hexdigest()
        section = f'Общие правила пользователя. Источник: {self.path}\nSHA256: {digest}\n\n{text}'
        if len(section) > MAX_CHARS:
            raise ValueError('правила превышают бюджет системной секции')
        self.parts(section)  # Reject content that cannot fit without truncation.
        return section, digest

    @staticmethod
    def parts(section):
        if len(section) <= 4000:
            return section, ''
        cut = section.rfind('\n\n', max(1, len(section) - 4000), 4000)
        if cut < 0:
            raise ValueError('правила нельзя разделить по абзацам в пределах бюджета')
        return section[:cut], section[cut + 2:]

    def render_part(self, session_info, index):
        return self.parts(self.render(session_info))[index]

    def render(self, session_info):
        session_id = str(session_info.get('session_id', ''))
        self.rendered.pop(session_id, None)
        try:
            section, digest = self.read()
        except (OSError, UnicodeError, ValueError):
            return 'Общие правила недоступны. Общение заблокировано плагином shared-agent-rules.'
        if session_id:
            self.rendered[session_id] = digest
        return section

    def restored(self, session_id, section):
        # A fresh gateway can reuse a previously frozen prompt without calling
        # render(). Validate its actual text and digest, not a local success flag.
        import sqlite3
        from contextlib import closing
        home = self.path.parent.parent
        database = home / 'state.db'
        if not (home / '.persistent-worker').is_file() or database.is_symlink():
            return False
        try:
            with closing(sqlite3.connect(database.as_uri() + '?mode=ro', uri=True, timeout=1)) as db:
                row = db.execute('SELECT p.hash,p.prompt FROM sessions s JOIN system_prompts p '
                                 'ON p.hash=s.system_prompt_hash WHERE s.id=?', (str(session_id),)).fetchone()
            return bool(row and sha256(row[1].encode()).hexdigest() == row[0]
                        and all(part in row[1] for part in self.parts(section) if part))
        except (sqlite3.Error, OSError, TypeError, ValueError):
            return False

    def guard(self, session_id='', **kwargs):
        try:
            section, digest = self.read()
        except (OSError, UnicodeError, ValueError) as exc:
            return {'action': 'block', 'message': f'Не удалось загрузить общие правила из {self.path} ({type(exc).__name__}). Проверьте файл; затем начните новую сессию Hermes.'}
        if session_id and str(session_id) not in self.rendered and self.restored(session_id, section):
            self.rendered[str(session_id)] = digest
        if not session_id or self.rendered.get(str(session_id)) != digest:
            return {'action': 'block', 'message': 'Общие правила не загружены в этой сессии либо изменены. Начните новую сессию Hermes (/new).'}
        return None


def register(ctx):
    policy = RulesPolicy(RULES_PATH)
    for index in range(2):
        ctx.register_system_prompt_section(
            f'{SECTION_ID}.{index + 1}',
            lambda info, index=index: policy.render_part(info, index),
            position='after_memory', max_chars=4000,
        )
    ctx.register_hook('pre_llm_call', policy.guard)

