"""Generate from export.go and cross-check against every public leaf of the matching official binary."""
import concurrent.futures, json, os, re, subprocess, sys, tempfile, collections
from pathlib import Path
here=Path(__file__).resolve().parents[1]
cli=Path(sys.argv[1]).resolve()
tree=json.loads(Path(sys.argv[2]).read_text())
tmp=tempfile.TemporaryDirectory()
def run(*args):
    return subprocess.check_output([cli,*args],env={**os.environ,'LARKSUITE_CLI_CONFIG_DIR':tmp.name,'LARKSUITE_CLI_NO_UPDATE_NOTIFIER':'1','LARKSUITE_CLI_NO_SKILLS_NOTIFIER':'1'},text=True,timeout=15)
assert run('--version').strip()=='lark-cli version 1.0.101'
domains=re.findall(r'^  (\w+) +',run('--help').split('Lark domains:')[1].split('Agent tooling:')[0],re.M)
apis={r['name']:r for r in json.loads(run('schema'))}
events=json.loads(run('event','list','--json'))
short={k for k in tree if ' +' in k}
items={k:v for k,v in tree.items() if not any(s.startswith(k+' ') for s in tree)}
assert set(apis).issubset(items)
local=set('''apps +git-credential-init|apps +git-credential-list|apps +git-credential-remove|apps +init|apps +env-pull|apps +env-set|apps +openapi-key-create|apps +openapi-key-reset|apps +plugin-install|apps +plugin-uninstall|apps +plugin-list|drive +sync|drive +pull|drive +push|drive +status|event stop'''.split('|'))
# Never infer write safety from the command's spelling.
special={'api':'openapi','event consume':'stream','mail +watch':'stream','auth login':'connection','config init':'connection','auth qrcode':'connection',
'auth status':'diagnostic','auth list':'diagnostic','auth check':'diagnostic','auth scopes':'diagnostic','profile list':'diagnostic','whoami':'diagnostic','doctor':'diagnostic',
'schema':'reference','skills read':'reference','skills list':'reference','event schema':'reference','event list':'reference','event status':'reference'}
for k in 'drive +pull|drive +push|drive +status|drive +sync|apps +init|apps +plugin-install|apps +plugin-list|apps +plugin-uninstall'.split('|'):special[k]='project'
for k in 'profile use|profile rename|profile remove|auth logout|config default-as|event stop'.split('|'):special[k]='management'
special['config show']='diagnostic'
titles=json.loads((here/'scripts/titles.json').read_text())
def inspect(k):
    x=items[k]
    x['title']=titles.get(k,x['description'][:60])
    helptext=run(*k.split(),'--help')
    assert 'lark-cli '+k in helptext,(k,helptext[:130])
    risk=re.search(r'^Risk: (\S+)',helptext,re.M)
    assert (risk[1] if risk else '')==x['risk'],(k,risk,x['risk'])
    domain=k.split()[0]
    x['domain']=domain
    x['type']='shortcut' if k in short else 'api' if k in apis else 'event' if domain=='event' else 'utility'
    if not x['risk']:x['risk']='local'
    if k in apis:
        a=apis[k]
        meta=a['_meta']
        assert x['risk']==meta['risk']
        x['identities']=meta['access_tokens']
        x['scopes']={'alternatives':meta.get('scopes',[]),'required':meta.get('required_scopes',[])}
        x['summary']=a.get('description','')
        x['inputSchema']=a['inputSchema']
    if k in short:
        x['identities']=x.get('identities') or ['user']
        x['scopes']={k:v for k,v in x['scopes'].items() if v}
    x['mode']=special.get(k,'local' if k in local or x['type']=='utility' else 'mcp')
    if x['mode']=='mcp':
        assert x['type'] in ('api','shortcut') and x['identities'] and x['risk'] in ['read','write','high-risk-write']
        assert 'dry-run' in x['flags'] and 'as' in x['flags']
        assert ('yes' in x['flags'])==(x['risk']=='high-risk-write'),k
    x['flags'].pop('help',None)
    if x['mode']=='local':x['guidance']='Use the pinned CLI in the intended local project/terminal. Do not expose secrets or change accounts implicitly. For mirror operations preview and check deletions first.'
    x['effect']='read' if x['risk']=='read' else 'write'
    if k in ['docs +script','base +record-share-link-create','apps +html-publish','apps +db-execute','event consume','mail +watch']:x['effect']='write'
    return x
with concurrent.futures.ThreadPoolExecutor(5) as e:
    actual={d+' '+n for d,h in zip(domains,e.map(lambda d:run(d,'--help'),domains)) for n in re.findall(r'^  (\+\S+) +',h,re.M)}
    assert actual==short,(actual-short,short-actual)
    commands=list(e.map(inspect,sorted(items)))
catalog={'version':'1.0.101','domains':domains,'commands':commands,'events':[{k:v for k,v in r.items() if k in ('key','description','auth_types','required_console_events')} for r in events]}
(here/'mcp/catalog.json').write_text(json.dumps(catalog,ensure_ascii=False,separators=(',',':'))+'\n')
print('All leaf help verified',len(commands),'events',len(events),'domains',len(domains))
for attr in ('mode','type','risk'):print(attr,collections.Counter(r[attr] for r in commands))
print('business',sum(r['domain'] in domains for r in commands))
