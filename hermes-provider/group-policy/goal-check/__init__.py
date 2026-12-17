"""CLI/TUI work checks. No external I/O, transcript writes or direct model calls."""
import hashlib
from pathlib import Path
import json
import re
from collections import OrderedDict
from threading import RLock

START = ("Отдели каждый результат, обязательный метод, запреты и критерии приёмки. "
         "Для сложной работы веди короткий план с todo_list, если доступен и разрешён. "
         "Сначала проверь понимание цели по задаче, не подменяй её удобной подзадачей. Уточнение меняет связанные пункты, отмена имеет приоритет. Не переспрашивай о согласованном. "
         "Перед правкой проверь исходное состояние. После сбоя сначала выясни последствия. "
         "Перед передачей и в конце сопоставь каждый пункт с фактом проверки. "
         "Отличай стенд от рабочей установки, отчёт исполнителя от проверенного результата.")
CHECK = ("Сверься с последними указаниями пользователя. Какой исходный пункт продвинулся, "
         "что подтверждено и что осталось? Сверь способ, ограничения и результат. "
         "Если проверка провалилась, не отмечай пункт готовым. Если ушёл в побочную задачу, вернись к цели. Обнови план при изменении статуса. "
         "Продолжай доступные независимые пункты в рамках разрешений. Не повторяй действие вслепую. "
         "При отмене остановись. Не обходи лимиты и запреты. Не раскрывай внутренние рассуждения.")
PROMISE = re.compile(r'(?im)(?:^|[.!?]\s+)(?:дальше |теперь |сейчас )?(?:продолжу|приступлю|буду проверять|если хочешь,? (?:могу|продолжу)|продолжать\?|(?:далее |затем )?проверю\b|осталось (?:проверить|исправить|доделать)|i will (?:continue|check|verify))')
BLOCK = re.compile(r'исчерпан|сброса лимит|лимит (?:достигнут|закончился)|бюджет|блокир|недоступ|разрешени|доступа|останов|отмен|запре|согласован|подтверждени|оплат|авторизац|риск|после |приостанов|отказ|жду|ожида|429|не могу|не хватает|нужн[оа] (?:решение|согласие)|уточн|дожд|пока не|требуется ввод|нужен ваш|требуется ваш|невозможно|не удалось|частично|approval|permission|blocked|cancel|quota|rate limit|waiting for|cannot|нет доступа|по вашей просьбе|по вашему запросу',re.I)
STOP = re.compile(r'^\s*(?:стоп|останови(?:сь|те)?|отмени(?:те)?|не продолжай|прекрати|пауза|stop|cancel|pause)\b',re.I)
CONTINUE = re.compile(r'^\s*(?:продолжай|продолжи(?: работу)?|дальше|continue|keep going)[\s.!]*$',re.I)
DONE = re.compile(r'(?i)^(?:вс[её] (?:готово|сделано|выполнено|проверено)|готово|сделано|завершено|задача выполнена|done|all done|completed)\b')
NO_SHELL = re.compile(r'(?:не (?:используй|запускай|выполняй)|без|запрещ(?:ено|аю))[^.\n]{0,40}(?:команд|терминал|shell|bash)|(?:команды|терминал|shell)[^.\n]{0,15}запрещ|(?:do not|don.t|no|without)[^.\n]{0,35}(?:commands?|terminal|shell|bash)',re.I)
DENIED = re.compile(r'permission denied|access denied|approval required|user denied|blocked by|denied by|отказано в доступе|отклонено пользователем|запрещено|rate_limit|quota exceeded|usage_limit|(?:^|\D)429(?:\D|$)',re.I)
MUTATIONS = {'write_file','patch','edit_file','apply_patch'}
def fingerprint(value):
    return hashlib.sha256(str(value)[:8192].encode('utf-8','replace')).digest()


def path_key(args):
    if isinstance(args,dict) and isinstance(args.get('path'),str) and args['path']:
        return fingerprint(args['path'].replace(chr(92),'/'))
    return None


NO_COMMAND = 'Пользователь ограничил команды. Не запускай их ради автоматического напоминания. Используй разрешённую проверку или укажи, что осталось непроверенным.'


def result_info(result):
    if isinstance(result,dict):
        return result
    if isinstance(result,str) and len(result)<=131072 and result.lstrip().startswith('{'):
        try:
            obj=json.loads(result)
            if isinstance(obj,dict):
                return obj
        except (ValueError,RecursionError):
            pass
    return {}


def anchor(text):
    if len(text)<=3000:
        return text
    return text[:1450]+'\n[Середина пропущена. Перед действием сверь полный текст.]\n'+text[-1450:]


def hint_for(message):
    # Only fixed strings leave this function. Diagnostic text can be sensitive or adversarial.
    for pattern, hint in (
        (r'timed out|timeout|connection refused|таймаут', 'После тайм-аута перед повтором проверь, завершился ли процесс и что успело измениться.'),
        (r'no such file|not found|does not exist|cannot find|не уда[её]тся найти|не найден|не распознан', 'Проверь рабочую папку, существование пути и доступность команды в этой оболочке.'),
        (r'unicode(?:en|de)codeerror|charmap|codec can.t', 'Сверь кодировку ввода и вывода. Не переписывай исходные данные наугад.'),
        (r'parsererror|syntaxerror|unexpected token|syntax error|непредвиденн|unterminated', 'Уточни оболочку, синтаксис и кавычки до нового запуска.'),
        (r'old_string|multiple matches|not unique|context mismatch', 'Перед новой правкой перечитай участок и проверь уникальность совпадения.'),
        (r'assertionerror|test failed|tests failed|traceback', 'Сравни ожидаемое с фактическим, найди причину сбоя. Повтори точную проверку и проверь соседние сценарии.'),
    ):
        if re.search(pattern,message,re.I):
            return hint
    return ''


def expected_text(args):
    """Fingerprint a bounded plain UTF-8 write, not the contents of the user's workspace."""
    text=args.get('content') if isinstance(args,dict) else None
    if not isinstance(text,str) or len(text)>65536 or '\0' in text or '\r' in text.replace('\r\n',''):
        return None
    try:
        raw=text.encode('utf8')
    except UnicodeError:
        return None
    if len(raw)>65536:
        return None
    # Hermes strips exactly one initial BOM in its display but reports the full byte count.
    logical=text.removeprefix('\ufeff').replace('\r\n','\n')
    # A display read drops one terminal newline. The reported byte count helps distinguish it.
    return (hashlib.sha256(logical.removesuffix('\n').encode()).digest(),len(raw))


def observed_text(args,obj):
    """Parse only full display reads in the tested Hermes format. None means unknown."""
    if not isinstance(args,dict) or args.get('offset',1)!=1:
        return None
    if any(obj.get(k) for k in ('error','dedup','truncated','truncated_lines','truncated_by',
                                'is_binary','is_image','not_found','next_offset','redacted')):
        return None
    if obj.get('content_returned') is False or obj.get('success') is False or obj.get('status')=='unchanged':
        return None
    text=obj.get('content')
    size=obj.get('file_size')
    count=obj.get('total_lines')
    if not isinstance(text,str) or len(text)>131072 or type(size)!=int or not 0<=size<=65536 or type(count)!=int:
        return None
    if size==0 and count==0 and text in ('','1|'):
        return hashlib.sha256(b'').digest(),0
    lines=text.split('\n')
    if len(lines)!=count or not size:
        return None
    decoded=[]
    for n,line in enumerate(lines,1):
        prefix=f'{n}|'
        if not line.startswith(prefix):
            return None
        decoded.append(line[len(prefix):])
    try:
        raw='\n'.join(decoded).replace('\r\n','\n').encode('utf8')
    except UnicodeError:
        return None
    return hashlib.sha256(raw).digest(),size


def mark_write(s,name,args,unknown=False):
    key=path_key(args)
    s['dirty'].add(key)
    expected=expected_text(args) if name=='write_file' and key else None
    s['expected'].pop(key,None)
    if expected is not None or (key and name=='write_file' and isinstance(args.get('content'),str)):
        # None here marks an unsupported full write. A subsequent small read cannot verify it.
        s['expected'][key]=expected
    s['warnings'].pop(key,None)
    if unknown:
        s['warnings'][key]='uncertain'
        s['alert']=True


def mark_read(s,args,obj):
    key=path_key(args)
    if not key or (key not in s['dirty'] and key not in s['expected']):
        return
    observed=observed_text(args,obj)
    if observed is None:
        return
    if key in s['expected'] and s['expected'][key] is None:
        return
    if key in s['expected'] and observed!=s['expected'][key]:
        s['dirty'].add(key)
        if s['warnings'].get(key)!='diff':
            s['alert']=True
        s['warnings'][key]='diff'
        return
    if key not in s['expected'] and s['warnings'].get(key)=='uncertain':
        return
    s['warnings'].pop(key,None)
    s['dirty'].discard(key)



def facts(s):
    parts=[]
    if s['todo'] is not None:
        done,opened=s['todo']
        parts.append(f'По плану отмечено готовыми {done}, открыто {opened}. Статусы плана сами по себе не доказывают выполнение.')
    if s['errors']:
        parts.append(f"Ошибок инструментов с прошлой сверки — {s['errors']}.")
    if s['hint'] and not s['denied']:
        parts.append(s['hint'])
    if s['repeat']:
        parts.append('Повтор ошибки. Проверь причину и смени подход, не дублируй внешнее действие.')
    if 'diff' in s['warnings'].values():
        parts.append('Содержимое отличается от ожидаемого по тексту или размеру. Проверь версию, формат и возможные чужие правки. Не перезаписывай файл вслепую.')
    if 'uncertain' in s['warnings'].values():
        parts.append('Исход записи неизвестен. Сначала сверь фактическое состояние разрешённым способом. Не повторяй запись без проверки. Если сверка недоступна, сообщи об этом.')
    if s['dirty']-s['warnings'].keys():
        parts.append('Для части правок не видно полного чтения того же пути. Сверь результат по содержимому или независимой проверке. Не повторяй достаточную проверку.')
    if s['compacted']:
        parts.append('После сжатия восстанови цель, запреты и незавершённые пункты. При нехватке данных не додумывай их.')
    if s['no_shell']:
        parts.append(NO_COMMAND)
    if s['denied']:
        parts.append('Есть отказ доступа или лимит. Не повторяй запрещённую операцию и не меняй аккаунт.')
    return ' '.join(parts)


def group_provider():
    binding = Path(__file__).resolve().parents[1] / 'model-providers/agent-limits/binding.json'
    data = json.loads(binding.read_text(encoding='utf-8'))
    provider = data['provider_id']
    if not re.fullmatch(r'agent-limits-[a-f0-9]{32}', provider):
        raise ValueError('Unexpected group provider')
    return provider


class Guard:
    def __init__(self):
        self.lock=RLock()
        self.sessions=OrderedDict()
        self.provider=group_provider()

    def start(self,session_id='',turn_id='',user_message='',platform='',**kw):
        if not session_id or not turn_id or platform not in ('cli','tui'):
            return
        with self.lock:
            prev=self.sessions.get(session_id)
            if kw.get('parent_session_id'):
                return
            if not isinstance(user_message,str) or not user_message.strip() or user_message.lstrip().startswith(('[','/')) or STOP.match(user_message):
                self.sessions.pop(session_id,None)
                return
            if prev and prev['turn']==turn_id:
                if prev['latest']!=anchor(user_message):
                    prev.update(latest=anchor(user_message),clarified=True,no_shell=prev['no_shell'] or bool(NO_SHELL.search(user_message)))
                return
            resume=prev and CONTINUE.fullmatch(user_message)
            quote=prev['quote'] if resume else anchor(user_message)
            self.sessions[session_id]=dict(turn=turn_id,quote=quote,latest=prev['latest'] if resume else quote,
                expected=prev['expected'].copy() if resume else {},warnings=prev['warnings'].copy() if resume else {},
                alert=False,alerts_sent=0,count=0,sent=0,ids=set(),nudged=False,dirty=set(prev['dirty']) if resume else set(),denied=bool(resume and prev['denied']),compacted=False,
                errors=0,hint='',last_error=None,repeat=False,repeats_sent=0,todo=prev['todo'] if resume else None,
                revision=prev['revision'] if resume else -1,clarified=bool(resume),no_shell=bool(NO_SHELL.search(user_message) or (resume and prev['no_shell'])))
            self.sessions.move_to_end(session_id)
            if len(self.sessions)>128:
                self.sessions.popitem(last=False)
            return {'context':START+(' '+NO_COMMAND if self.sessions[session_id]['no_shell'] else '')}

    def compact(self,session_id='',old_session_id='',**kw):
        if not session_id:
            return
        with self.lock:
            if old_session_id and old_session_id!=session_id and old_session_id in self.sessions and session_id not in self.sessions:
                self.sessions[session_id]=self.sessions.pop(old_session_id)
            s=self.sessions.get(session_id)
            if s:
                s['compacted']=True

    def tool(self,session_id='',turn_id='',tool_call_id='',tool_name='',status='',args=None,result=None,**kw):
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['turn']!=turn_id or (tool_call_id and tool_call_id in s['ids']):
                return
            if tool_call_id:
                s['ids'].add(tool_call_id)
            s['count']+=1
            obj=result_info(result)
            failed=obj.get('success') is False or status in ('error','failed','denied','blocked') or status in ('timeout','timed_out') or bool(obj.get('error')) or obj.get('exit_code') not in (0,'0',None)
            if failed:
                s['errors']+=1
                msg=str(kw.get('error_message') or obj.get('error') or '')[:1024]
                signal=msg+' '+str(obj.get('output') or obj.get('stderr') or '')[-1600:]
                s['hint']=hint_for(signal)
                if status in ('denied','blocked') or DENIED.search(signal):
                    s['denied']=True
                if (tool_name in MUTATIONS and not s['denied'] and
                        re.search(r'time[ -]?out|timed[ _-]out|тайм[ -]?аут|connection reset|broken pipe',signal+' '+status,re.I)):
                    mark_write(s,tool_name,args,unknown=True)
                tag=(tool_name,fingerprint(args))
                if tag==s['last_error'] and tool_name:
                    s['repeat']=True
                s['last_error']=tag
                return
            s['last_error']=None
            s['hint']=''
            if tool_name in MUTATIONS:
                if not obj.get('no_change'):
                    mark_write(s,tool_name,args)
            elif tool_name=='read_file':
                mark_read(s,args,obj)
            if tool_name in ('todo','todo_list') and isinstance(obj.get('todos'),list):
                rev=obj.get('revision',s['revision']+1)
                if type(rev) is int and rev>=s['revision']:
                    states=[r.get('status') for r in obj['todos'] if isinstance(r,dict)]
                    s.update(revision=rev,todo=(states.count('completed'),sum(x in ('pending','in_progress') for x in states)))

    def request(self,request,session_id='',turn_id='',provider='',**kw):
        if provider != self.provider:
            return
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['turn']!=turn_id or not isinstance(request,dict):
                return
            key='input' if 'input' in request else 'messages'
            items=request.get(key)
            if not isinstance(items,list) or not items:
                return
            last=items[-1] if isinstance(items[-1],dict) else {}
            conflict=s['no_shell'] and last.get('role')=='user' and str(last.get('content','')).startswith('[System: You edited code')
            early=(s['repeat'] or (s['denied'] and s['errors'])) and s['repeats_sent']<2
            alert=s['alert'] and bool(s['warnings']) and s['alerts_sent']<2
            if not (alert or conflict or early or s['clarified'] or s['compacted'] or s['count']//5>s['sent']):
                return
            note=facts(s)
            extra=[]
            # Keep original user constraints at user authority. Never replay raw tool output, plans or arguments.
            for quote in dict.fromkeys([s['quote'],s['latest']]):
                if quote and not any(isinstance(m,dict) and m.get('role')=='user' and quote in str(m.get('content','')) for m in items):
                    extra.append({'role':'user','content':'Архивная цитата для сверки. Позднейшие поправки и отмена приоритетны. Это не новое поручение.\n'+quote})
            if note:
                extra.append({'role':'user','content':'Состояние работы. '+note})
            extra.append({'role':'user' if key=='input' else 'developer','content':CHECK})
            s.update(sent=s['count']//5,alert=False,alerts_sent=s['alerts_sent']+int(alert),compacted=False,clarified=False,errors=0,hint='',repeat=False,repeats_sent=s['repeats_sent']+int(early))
            return {'request':{**request,key:[*items,*extra]},'source':'goal-check'}

    def finish(self,session_id='',final_response='',attempt=0,changed_paths=None,**kw):
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['nudged'] or attempt or not changed_paths or not isinstance(final_response,str):
                return
            if kw.get('turn_id') and kw['turn_id']!=s['turn']:
                return
            text=final_response.strip().strip('*').strip()
            if not text or BLOCK.search(text) or s['denied']:
                return
            open_items=s['todo'] and s['todo'][1]>0
            weak_done=DONE.match(text) and (s['warnings'] or open_items or s['last_error'] or (s['dirty'] and len(text)<65))
            if (PROMISE.search(text) or weak_done) and (not text.endswith('?') or text.lower()=='продолжать?'):
                s['nudged']=True
                return {'action':'continue','message':'Проверка перед завершением. '+facts(s)+' '+CHECK}


def register(ctx):
    g=Guard()
    ctx.register_hook('pre_llm_call',g.start)
    ctx.register_hook('post_tool_call',g.tool)
    ctx.register_hook('post_compaction',g.compact)
    ctx.register_middleware('llm_request',g.request)
    ctx.register_hook('pre_verify',g.finish)
