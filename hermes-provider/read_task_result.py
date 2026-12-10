"""Read only the latest assistant reply from an owned worker's private database."""
from pathlib import Path
import json,sqlite3,sys
home=Path(sys.argv[1]).resolve();task_id=sys.argv[2];revision=int(sys.argv[3])
binding=json.loads((home/'plugins/model-providers/agent-limits/binding.json').read_text(encoding='utf-8'))
if binding.get('task',{}).get('taskId')!=task_id or binding['task'].get('revision')!=revision:raise ValueError('Worker task identity mismatch')
file=home/'state.db'
if file.is_symlink():raise ValueError('Worker state unavailable')
result={'resultAvailable':False}
if file.is_file():
 with sqlite3.connect(file.as_uri()+'?mode=ro',uri=True,timeout=2) as db:
  rows=db.execute("SELECT content,tool_calls,finish_reason,timestamp FROM messages WHERE role='assistant' AND active=1 AND content IS NOT NULL AND length(content)>0 ORDER BY id DESC LIMIT 1").fetchall()
  if rows:
   text,calls,finish,at=rows[0]
   if not calls or calls in ('[]','null'):
    result={'resultAvailable':True,'text':text[:12000],'truncated':len(text)>12000,'finishReason':finish,'timestamp':at}
print(json.dumps(result,ensure_ascii=True))
