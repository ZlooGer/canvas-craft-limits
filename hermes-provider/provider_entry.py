"""Native provider entry for one immutable, token-free group launch."""
from pathlib import Path
import json
from providers import ProviderProfile, register_provider
from .authority import Authority
from .binding import Binding, OFFICIAL_BASE
from .guarded_client import BoundRefusal, make_client
from .renewal import Renewal
from .proxy_rules import ProxyBook

snapshot=json.loads(Path(__file__).with_name('binding.json').read_text(encoding='utf-8'))
bound=Binding(snapshot['group_id'],snapshot['account_id'])
if snapshot.get('version')!=1 or snapshot.get('provider_id')!=bound.provider_id:
    raise ValueError('Group launch binding is unavailable')
authority=Authority.restore(snapshot['principal_binding'])
if authority.identities!=tuple(snapshot['account_ids']) or bound.account_id not in authority.identities:
    raise ValueError('Group launch membership is unavailable')
source=Renewal(authority,Path(snapshot['refresh_state']))
routes=ProxyBook(snapshot['proxy_store']) if 'proxy_store' in snapshot else None
route_key='agent-limits-route-'+bound.provider_id

class DeniedClient:
    HERMES_SKIP_ASYNC_WRAP=True
    api_key=route_key
    base_url=OFFICIAL_BASE
    @property
    def responses(self):return self
    @property
    def chat(self):return self
    @property
    def completions(self):return self
    def create(self,*args,**kwargs):raise BoundRefusal('Group client could not be constructed safely')
    def close(self):pass

def stop_on_error(error,**kwargs):
    return {'reason':'auth_permanent','retryable':False,'should_fallback':False,
            'should_rotate_credential':False,'should_compress':False,
            'message':'Group request stopped; foreign accounts are not permitted'}

class GroupProfile(ProviderProfile):
    def resolve_api_key_secret(self):return route_key,'agent-limits-group-route'
    def seed_pool_credentials(self,**kwargs):return []
    def prepare_pool_entry(self,entry,api_key):raise BoundRefusal('Alias credential pools are forbidden')
    def refresh_runtime_credentials(self,*,reason):return route_key,OFFICIAL_BASE
    def api_mode_for_model(self,model,*,api_key=None):return 'codex_responses'
    def create_client(self,**client_kwargs):
        try:
            from agent.auxiliary_client import CodexAuxiliaryClient
            # The stock async adapter preserves this guarded sync transport.
            class GroupClient(CodexAuxiliaryClient):
                def __getattr__(self,name):return getattr(self._real_client,name)
            return GroupClient(make_client(source,task=snapshot.get('task'),routes=routes),snapshot['model'])
        except Exception:
            # Native factories swallow raised exceptions into standard clients.
            return DeniedClient()

profile=GroupProfile(name=bound.provider_id,display_name='Agent Limits · group',
                     api_mode='codex_responses',auth_type='api_key',
                     env_vars=('AGENT_LIMITS_BINDING_ONLY',),base_url=OFFICIAL_BASE,
                     supports_model_listing=False,supports_health_check=False,
                     fallback_models=(snapshot['model'],),classify_api_error=stop_on_error)
register_provider(profile)
