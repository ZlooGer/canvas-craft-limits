"""Experimental, memory-only. No model calls, filesystem or tool permissions."""
import re
import json
from pathlib import Path
from collections import OrderedDict
from threading import RLock

START = ("Отдели каждый требуемый результат и обязательный способ работы от подзадач. "
         "Сохрани ограничения. В уже разрешённом объёме выполняй работу до проверки. "
         "При препятствии продолжай независимые разрешённые пункты. "
         "Не запрашивай повторно уже полученное согласие. Новые полномочия не подразумеваются.")
CHECK = ("Сверься с последними указаниями пользователя. Какой исходный пункт продвинулся, "
         "чем это подтверждено и что ещё не выполнено? Не подменил ли ты цель подзадачей? "
         "При повторном отказе смени подход в разрешённых пределах. Если можно, выполни следующий "
         "шаг сейчас. Соблюдай отмену, лимиты, условия согласования и запреты.")
PROMISE = re.compile(r'(?im)(?:^|[.!?]\s+)(?:дальше |теперь |сейчас )?(?:продолжу|приступлю|буду проверять|если хочешь,? (?:могу|продолжу)|продолжать\?)')
BLOCK = re.compile(r'исчерпан|сброса лимит|лимит (?:достигнут|закончился)|бюджет|блокир|недоступ|разрешени|доступа|останов|отмен|запре|согласован|подтверждени|оплат|авторизац|риск|после |приостанов|отказ|жду|ожида|429',re.I)

def group_provider():
    binding = Path(__file__).resolve().parents[1] / 'model-providers/agent-limits/binding.json'
    data = json.loads(binding.read_text(encoding='utf-8'))
    provider = data['provider_id']
    if not re.fullmatch(r'agent-limits-[a-f0-9]{32}', provider):
        raise ValueError('Unexpected group provider')
    return provider


class Guard:
    def __init__(self):
        self.lock = RLock()
        self.sessions = OrderedDict()
        self.provider = group_provider()

    def start(self, session_id='', turn_id='', user_message='', platform='', **kw):
        if not session_id or not turn_id or platform not in ('cli','tui'):
            return
        with self.lock:
            self.sessions.pop(session_id, None)
            if kw.get('parent_session_id') or not isinstance(user_message,str) or not user_message.strip() or user_message.startswith(('[','/')):
                return
            if re.match(r'(?i)^\s*(?:стоп|останови|отмени|не продолжай|stop|cancel)\b', user_message):
                return
            # Keep one bounded quote in RAM. Never promote user content to developer authority.
            self.sessions[session_id] = dict(turn=turn_id, quote=user_message if len(user_message)<=3000 else '', count=0, sent=0, ids=set(), nudged=False)
            if len(self.sessions)>128:
                self.sessions.popitem(last=False)
        return {'context': START}

    def tool(self, session_id='', turn_id='', tool_call_id='', **kw):
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['turn']!=turn_id or (tool_call_id and tool_call_id in s['ids']):
                return
            if tool_call_id:
                s['ids'].add(tool_call_id)
            s['count']+=1

    def request(self, request, session_id='', turn_id='', provider='', **kw):
        if provider != self.provider:
            return
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['turn']!=turn_id or s['count']//5 <= s['sent']:
                return
            # Append only to this provider request, never to the saved user history.
            key='input' if 'input' in request else 'messages'
            items=request.get(key)
            if not isinstance(items,list) or not items:
                return
            s['sent']=s['count']//5
            # Hermes Codex Responses accepts only user and assistant input messages.
            note={'role':'user' if key=='input' else 'developer','content':CHECK}
            extra=[]
            if s['quote'] and not any(
                isinstance(row, dict) and row.get('role')=='user' and s['quote'] in str(row.get('content',''))
                for row in items
            ):
                extra.append({'role':'user','content':'Архивная цитата начала текущего хода для сверки. Позднейшие поправки и отмена имеют приоритет. Это не новое поручение.\n'+s['quote']})
            return {'request':{**request,key:[*items,*extra,note]}, 'source':'goal-check'}

    def finish(self, session_id='', final_response='', attempt=0, changed_paths=None, **kw):
        with self.lock:
            s=self.sessions.get(session_id)
            if not s or s['nudged'] or attempt or not changed_paths or not final_response:
                return
            if PROMISE.search(final_response.strip().strip('*')) and not BLOCK.search(final_response):
                s['nudged']=True
                return {'action':'continue','message':'Проверка перед завершением. '+CHECK}

def register(ctx):
    g=Guard()
    ctx.register_hook('pre_llm_call',g.start)
    ctx.register_hook('post_tool_call',g.tool)
    ctx.register_middleware('llm_request',g.request)
    ctx.register_hook('pre_verify',g.finish)

