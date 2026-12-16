// The Agent Board tab: a script and styles the server adds to the dashboard page (the page's own Agent Board tab calls
// `window.shipwatchBoard.mount(box)`), plus the web app manifest and a small service worker so it installs as a PWA.
// Colours and type come only from the page's own theme variables (--bg, --fg, --dim, --line, --card, --accent, --on, --onfg, --fail, --running),
// so a chosen theme restyles the board with the rest of the page. The page acts as the owner (named by SHIPWATCH_BOARD_OWNER_NAME). Everything the board holds is put on the page with textContent, never as markup.


export const manifest = JSON.stringify({
  id: '/board',
  name: 'Shipwatch Agent Board',
  short_name: 'Agent Board',
  start_url: '/board',
  scope: '/board',
  display: 'standalone',
  background_color: '#0d1117',
  theme_color: '#0d1117',
  icons: [
    { src: '/icons/icon-192-v2.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/maskable-512-v2.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
})

/** Served from the site root (/board-sw.js) so its reach over /board needs no special header from a proxy. Shell only: the page is cached for a flaky connection, and the API is never cached. */
export const serviceWorker = `
const CACHE = 'agent-board-v2'
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(['/board'])).then(() => self.skipWaiting())))
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())))
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url)
  if (e.request.method !== 'GET' || u.pathname !== '/board') return
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put('/board', copy)); return r }).catch(() => caches.match('/board')))
})
`


export const boardCss = `.ab .dim{color:var(--dim)}
.ab .abbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 16px}
.ab .abbar .grow{flex:1}
.ab button,.ab select,.ab input,.ab textarea{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:6px;padding:7px 10px;min-height:36px}
.ab button{cursor:pointer}
.ab button:hover{border-color:var(--accent)}
.ab button.primary{background:var(--on);border-color:var(--on);color:var(--onfg)}
.ab button.danger{color:var(--fail)}
.ab button.danger:hover{border-color:var(--fail)}
.ab button.ghost{background:none}
.ab :focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.ab .chip{border-radius:999px;padding:6px 12px}
.ab .chip[aria-pressed=true]{border-color:var(--running);color:var(--running);background:color-mix(in srgb,var(--running) 12%,var(--bg))}
.ab .lane{margin:0 0 22px}
.ab .lane>header{display:flex;align-items:baseline;gap:8px;margin:0 0 8px}
.ab .lane>header h2{font-size:16px}
.ab .lane>header .repo{color:var(--dim);font-size:12px}
.ab .lane>header .grow{flex:1}
.ab .cols{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.ab .col{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px;min-height:72px}
.ab .col>h3{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:2px 4px 8px;display:flex;justify-content:space-between}
.ab .empty{color:var(--dim);font-size:12px;text-align:center;padding:10px 4px;border:1px dashed var(--line);border-radius:6px}
.ab .card{display:block;width:100%;text-align:left;border:1px solid var(--line);border-left:4px solid var(--line);border-radius:6px;padding:8px 10px;margin:0 0 8px;background:var(--bg);cursor:pointer}
.ab .card:hover{border-color:var(--accent)}
.ab .card.amber{border-left-color:var(--running);background:color-mix(in srgb,var(--running) 12%,var(--bg))}
.ab .card.stalled{border-left-color:var(--fail)}
.ab .card .t{font-weight:600;overflow-wrap:anywhere}
.ab .meta{color:var(--dim);font-size:12px;margin-top:4px;display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center}
.ab .tag{font-size:11px;border:1px solid var(--line);border-radius:999px;padding:0 7px}
.ab .tag.amber{border-color:var(--running);color:var(--running)}
.ab .tag.red{border-color:var(--fail);color:var(--fail)}
.ab .card{touch-action:manipulation;user-select:none;-webkit-user-select:none}
.ab .col.drop{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--card))}
.ab .card.lifted{opacity:.35}
.abghost{position:fixed;z-index:2147483647;pointer-events:none;box-shadow:0 8px 24px color-mix(in srgb,var(--fg) 30%,transparent);background:var(--bg);color:var(--fg);border:1px solid var(--accent);border-left:4px solid var(--accent);border-radius:6px;padding:8px 10px;font-weight:600;font-size:14px;overflow-wrap:anywhere}
.ab .hint{padding:32px 16px;text-align:center;border:1px dashed var(--line);border-radius:8px;color:var(--dim)}
.ab .msgline{color:var(--fail);min-height:20px;margin:0 0 6px}
dialog.ab{background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:12px;padding:0;width:min(640px,calc(100% - 24px));max-height:calc(100dvh - 24px)}
dialog.ab::backdrop{background:color-mix(in srgb,var(--fg) 55%,transparent)}
.ab .dlg{padding:16px;display:grid;gap:12px}
.ab .dlg h2{font-size:18px;overflow-wrap:anywhere}
.ab .dlg label{display:grid;gap:4px;font-weight:600;font-size:13px}
.ab .dlg label span{font-weight:400;color:var(--dim)}
.ab .dlg input,.ab .dlg textarea,.ab .dlg select{width:100%;font-weight:400}
.ab .actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.ab .actions .grow{flex:1}
.ab pre{white-space:pre-wrap;margin:2px 0;font:inherit;overflow-wrap:anywhere}
.ab .sec{border-top:1px solid var(--line);padding-top:10px}
.ab .sec h3{font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--dim);margin:0 0 6px}
.ab .item{padding:6px 0;border-top:1px solid var(--line)}
.ab .item:first-of-type{border-top:0}
.ab .err{color:var(--fail);font-size:13px;min-height:18px}
.ab .dlg h2[tabindex]:focus{outline:none}
.ab .dlg .sec .actions{justify-content:flex-start;margin-top:8px}
.ab .dlg textarea{resize:vertical}
.ab .jump{display:none}
@media(max-width:820px){.ab .cols{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;gap:8px;margin:0 -16px;padding:0 16px 6px;scroll-padding:0 16px;scrollbar-width:none}
.ab .cols::-webkit-scrollbar{display:none}
.ab .col{flex:0 0 84%;scroll-snap-align:start}
.ab .jump{display:flex;gap:6px;margin:0 0 8px;overflow-x:auto;scrollbar-width:none}
.ab .jump button{flex:1 0 auto;min-height:34px;padding:4px 10px;font-size:12px;border-radius:999px;background:none;color:var(--dim)}
.ab .jump button.has{color:var(--fg);border-color:var(--accent)}
.ab .abbar>*{flex:1 1 auto}
.ab .abbar .grow{display:none}
.ab button,.ab select,.ab input,.ab textarea{min-height:44px;font-size:16px}
.ab .card{font-size:15px}
.ab .lane>header{align-items:center}
.ab .lane>header h2{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ab .lane>header .repo{display:none}
.ab .lane>header button{flex:none;white-space:nowrap;min-height:38px;font-size:14px}
.ab .actions>button{flex:1 1 auto}
dialog.ab{width:100%;max-width:none;margin:auto 0 0;border-radius:14px 14px 0 0;max-height:92dvh}
.ab .dlg{padding-bottom:max(16px,env(safe-area-inset-bottom))}}
@media(prefers-reduced-motion:no-preference){.ab .card,.ab button{transition:border-color .12s}}`

export const boardScript = `(function(){
var R={},KEEP={needs:false,agent:'',empty:false},DRAGGED=false,DRAGGING=false
var S={lanes:[],cards:[],messages:[],sessions:[],events:[]},OWNER='Owner',LOADED=false
var NAMES={todo:'To do',doing:'Doing',review:'Review',done:'Done'},ORDER=['todo','doing','review','done']
var $=function(i){return document.getElementById(i)}
function DLG(){var d=$('ab-dlg');if(!d){d=document.createElement('dialog');d.id='ab-dlg';d.className='ab';d.setAttribute('aria-labelledby','dlgTitle');d.addEventListener('click',function(e){if(e.target===d)d.close()});document.body.appendChild(d)}return d}
function el(t,c,x){var e=document.createElement(t);if(c)e.className=c;if(x!==undefined&&x!==null)e.textContent=x;return e}
function api(tool,body){return fetch('/api/board/ui/'+tool,{method:'POST',headers:{'Content-Type':'application/json','X-Shipwatch':'1'},body:JSON.stringify(body||{})}).then(function(r){return r.json()})}
function say(m){if(R.msg)R.msg.textContent=m||''}
function act(tool,body){return api(tool,body).then(function(r){say(r.ok?'':r.message);return load().then(function(){return r})}).catch(function(){say('Could not reach the server.');return {ok:false}})}
function load(){return api('state').then(function(r){if(r.ok){S=r.state;OWNER=r.ownerName||'Owner';LOADED=true;say('');draw()}}).catch(function(){say('Offline: showing the last board seen.')})}
function laneOf(c){return S.lanes.find(function(l){return l.id===c.laneId})}
function when(t){return new Date(t).toLocaleString([], {dateStyle:'medium',timeStyle:'short'})}
function visible(c){var a=R.agent.value;if(a&&c.assignedAgent!==a)return false;if(R.needs.getAttribute('aria-pressed')==='true'&&!c.needsOwner)return false;return true}
function draw(){
  if(!R.board||!R.board.isConnected)return
  var sel=R.agent,cur=sel.value,agents=[]
  S.cards.forEach(function(c){if(c.assignedAgent&&agents.indexOf(c.assignedAgent)<0)agents.push(c.assignedAgent)})
  sel.textContent='';sel.appendChild(new Option('All agents',''));agents.forEach(function(a){sel.appendChild(new Option(a,a))});sel.value=agents.indexOf(cur)<0?'':cur
  var n=S.cards.filter(function(c){return c.needsOwner}).length,chip=R.needs;chip.textContent='Needs '+OWNER.toLowerCase()+(n?' ('+n+')':'')
  /* The board redraws on every reload; on a phone each lane keeps the column it was swiped to. */
  var b=R.board,kept={};b.querySelectorAll('.cols[data-lane]').forEach(function(x){kept[x.getAttribute('data-lane')]=x.scrollLeft});b.textContent=''
  if(!S.lanes.length){var h=el('div','hint');h.appendChild(el('p',null,LOADED?'No lanes yet. A lane is one repo.':'Loading the board...'));if(LOADED){var bt=el('button','primary','Create the first lane');bt.onclick=laneForm;h.appendChild(bt)};b.appendChild(h);return}
  var hidden=0,shown=0
  S.lanes.forEach(function(l){
    /* A lane with no open work (nothing that is not done, after the filters) is hidden, unless asked for or a card is being dragged (so it can be a drop target). */
    var work=S.cards.some(function(c){return c.laneId===l.id&&c.status!=='done'&&visible(c)})
    if(!work&&!KEEP.empty&&!DRAGGING){hidden++;return}
    shown++
    var box=el('section','lane'),hd=el('header'),h2=el('h2',null,l.name);hd.appendChild(h2);hd.appendChild(el('span','repo',l.repo));hd.appendChild(el('span','grow'))
    var add=el('button','ghost','Add card');add.setAttribute('aria-label','Add a card to '+l.name);add.onclick=function(){cardForm(l.id)};hd.appendChild(add);box.appendChild(hd)
    var cols=el('div','cols'),total=0,jump=el('div','jump');jump.setAttribute('role','group');jump.setAttribute('aria-label','Columns of '+l.name);box.appendChild(jump)
    ORDER.forEach(function(s){
      var list=S.cards.filter(function(c){return c.laneId===l.id&&c.status===s&&visible(c)});total+=list.length
      var col=el('div','col'),h3=el('h3',null,NAMES[s]);col.setAttribute('data-lane',l.id);col.setAttribute('data-status',s);h3.appendChild(el('span',null,String(list.length)));col.appendChild(h3)
      /* On a phone one column shows at a time; these say what each holds and scroll to it. */
      var j=el('button',list.length?'has':'',NAMES[s]+' '+list.length);j.type='button';j.onclick=function(){cols.scrollTo({left:col.offsetLeft-cols.offsetLeft-16,behavior:'smooth'})};jump.appendChild(j)
      if(!list.length)col.appendChild(el('div','empty',s==='todo'?'Nothing waiting':'Empty'))
      list.forEach(function(c){
        var d=el('button','card'+(c.needsOwner?' amber':'')+(c.stalled?' stalled':''));d.type='button';d.appendChild(el('div','t',c.title))
        var m=el('div','meta');if(c.fromOwner)m.appendChild(el('span','tag','From '+OWNER.toLowerCase()))
        if(c.needsOwner)m.appendChild(el('span','tag amber','Needs '+OWNER.toLowerCase()));if(c.stalled)m.appendChild(el('span','tag red','Stalled'))
        m.appendChild(el('span',null,c.assignedAgent||'Unassigned'));d.appendChild(m);d.onclick=function(){if(DRAGGED){DRAGGED=false;return}openCard(c.id)};dragify(d,c);col.appendChild(d)})
      cols.appendChild(col)})
    cols.setAttribute('data-lane',l.id);box.appendChild(cols);b.appendChild(box);if(kept[l.id])cols.scrollLeft=kept[l.id]})
  if(!shown){var nh=el('div','hint');nh.appendChild(el('p',null,'No lane has open work.'));b.appendChild(nh)}
  if(hidden)b.appendChild(el('div','dim',hidden+' empty lane'+(hidden===1?'':'s')+' hidden. Use Empty lanes to show them.'))
}
/* ---- drag a card to any column of any lane: mouse at once, touch after a short hold so the page still scrolls ---- */
function dragify(node,c){
  node.addEventListener('pointerdown',function(e){
    if(e.button>0)return
    var sx=e.clientX,sy=e.clientY,touch=e.pointerType==='touch',on=false,ghost=null,over=null,timer=null,dx=0,dy=0
    function colAt(x,y){var t=document.elementFromPoint(x,y);var col=t&&t.closest?t.closest('.ab .col'):null;return col||null}
    function start(){on=true;var r=node.getBoundingClientRect();dx=sx-r.left;dy=sy-r.top;DRAGGING=true;draw();ghost=document.createElement('div');ghost.className='abghost';ghost.textContent=c.title;ghost.style.width=r.width+'px';document.body.appendChild(ghost);node.classList.add('lifted');place(sx,sy)}
    function place(x,y){ghost.style.left=(x-dx)+'px';ghost.style.top=(y-dy)+'px'}
    function mark(col){if(over&&over!==col)over.classList.remove('drop');over=col;if(col)col.classList.add('drop')}
    function move(ev){
      if(!on){var far=Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy);if(touch){if(far>8)finish(true);return}if(far<6)return;start()}
      ev.preventDefault();place(ev.clientX,ev.clientY);ghost.style.display='none';var col=colAt(ev.clientX,ev.clientY);ghost.style.display='';mark(col)}
    function block(ev){if(on)ev.preventDefault()}
    function finish(cancel){
      clearTimeout(timer);document.removeEventListener('pointermove',move);document.removeEventListener('pointerup',up);document.removeEventListener('pointercancel',cancelFn);document.removeEventListener('touchmove',block)
      DRAGGING=false;if(ghost)ghost.remove();node.classList.remove('lifted');var target=over;mark(null);if(on)draw()
      if(on){DRAGGED=true;setTimeout(function(){DRAGGED=false},0)}
      if(on&&!cancel&&target){var s=target.getAttribute('data-status'),ln=target.getAttribute('data-lane');if(s&&(s!==c.status||ln!==c.laneId)){var body={id:c.id,status:s};if(ln!==c.laneId){body.laneId=ln;c.laneId=ln;c.assignedAgent=null}c.status=s;draw();act('move',body)}}}
    function up(){finish(false)}
    function cancelFn(){finish(true)}
    document.addEventListener('pointermove',move,{passive:false});document.addEventListener('pointerup',up);document.addEventListener('pointercancel',cancelFn);document.addEventListener('touchmove',block,{passive:false})
    if(touch)timer=setTimeout(function(){start();if(navigator.vibrate)try{navigator.vibrate(15)}catch(x){}},320)
  })
}
/* ---- dialogs: one <dialog>, rebuilt for each form ---- */
function shell(title){var d=DLG();d.textContent='';var w=el('div','dlg'),h=el('h2',null,title);h.id='dlgTitle';w.appendChild(h);d.appendChild(w);return w}
function show(first){var d=DLG();if(!d.open)d.showModal();var h=$('dlgTitle');if(!first&&h){h.tabIndex=-1;h.focus()}}
function field(w,label,node,hint){var l=el('label',null,label);if(hint)l.appendChild(el('span',null,hint));l.appendChild(node);w.appendChild(l);return node}
function btns(w,list){var a=el('div','actions');list.forEach(function(x){var b=el('button',x.cls,x.text);b.type='button';b.onclick=x.fn;if(x.grow)a.appendChild(el('span','grow'));a.appendChild(b)});w.appendChild(a);return a}
function close(){DLG().close()}
function form(title,build,submitText,run){
  var w=shell(title),f=el('form');f.noValidate=true;w.appendChild(f);var err=el('div','err');err.setAttribute('role','alert')
  var first=build(f);f.appendChild(err)
  var a=el('div','actions'),c=el('button',null,'Cancel');c.type='button';c.onclick=close;var s=el('button','primary',submitText);s.type='submit';a.appendChild(c);a.appendChild(s);f.appendChild(a)
  f.style.display='grid';f.style.gap='12px'
  f.onsubmit=function(e){e.preventDefault();err.textContent='';s.disabled=true;run(err).then(function(ok){s.disabled=false;if(ok)close()})}
  show(first);if(first)first.focus()}
function laneForm(){
  form('New lane',function(f){
    var repo=el('input');repo.id='fRepo';repo.required=true;repo.placeholder='owner/name';repo.autocomplete='off';repo.autocapitalize='none';repo.spellcheck=false
    var name=el('input');name.placeholder='Same as the repo name if left empty';name.autocomplete='off'
    field(f,'Repository',repo,'One lane per repo, as owner/name.');field(f,'Display name',name,'Optional.')
    f._v={repo:repo,name:name};return repo},'Create lane',function(err){
    var v=DLG().querySelector('form')._v,r=v.repo.value.trim()
    if(!r){err.textContent='Enter the repository, for example owner/name.';return Promise.resolve(false)}
    return act('create_lane',{repo:r,name:v.name.value.trim()||r.split('/').pop()}).then(function(x){if(!x.ok)err.textContent=x.message||'Could not add the lane.';return !!x.ok})})}
function cardForm(laneId){
  if(!S.lanes.length){laneForm();return}
  form('New card',function(f){
    var lane=el('select');S.lanes.forEach(function(l){lane.appendChild(new Option(l.name+' ('+l.repo+')',l.id))});if(laneId)lane.value=laneId
    var title=el('input');title.required=true;title.maxLength=200;title.autocomplete='off'
    var body=el('textarea');body.rows=5
    field(f,'Lane',lane);var first=field(f,'Title',title);field(f,'Details',body,'Optional. Never put secrets on a card.')
    f._v={lane:lane,title:title,body:body};return first},'Create card',function(err){
    var v=DLG().querySelector('form')._v
    if(!v.title.value.trim()){err.textContent='Give the card a title.';return Promise.resolve(false)}
    return act('create_card',{laneId:v.lane.value,title:v.title.value.trim(),body:v.body.value.trim()}).then(function(x){if(!x.ok)err.textContent=x.message||'Could not add the card.';return !!x.ok})})}
function confirmBox(title,text,okText,fn,danger){var w=shell(title);w.appendChild(el('p',null,text));btns(w,[{text:'Cancel',fn:close},{text:okText,cls:danger?'danger':'primary',fn:function(){close();fn()}}]);show()}
function openCard(id){
  var c=S.cards.find(function(x){return x.id===id});if(!c)return;var l=laneOf(c),w=shell(c.title)
  var m=el('div','meta');m.appendChild(el('span',null,(l?l.name:'')));m.appendChild(el('span','tag',NAMES[c.status]))
  m.appendChild(el('span',null,'Opened by '+c.openedBy+' ·'));m.appendChild(el('span',null,c.assignedAgent?'Assigned to '+c.assignedAgent:'Unassigned'))
  if(c.fromOwner)m.appendChild(el('span','tag','From '+OWNER.toLowerCase()));if(c.needsOwner)m.appendChild(el('span','tag amber','Needs '+OWNER.toLowerCase()));if(c.stalled)m.appendChild(el('span','tag red','Stalled'))
  w.appendChild(m);if(c.body)w.appendChild(el('pre',null,c.body))
  if(c.handoff){var h=el('div','sec');h.appendChild(el('h3',null,'Handoff'));[['What was done',c.handoff.done],['Instructions from the owner',c.handoff.instructions],['What is left',c.handoff.left],['Links',c.handoff.links]].forEach(function(p){h.appendChild(el('strong',null,p[0]));h.appendChild(el('pre',null,p[1]||'-'))});w.appendChild(h)}
  var th=el('div','sec');th.appendChild(el('h3',null,'Thread'));var msgs=S.messages.filter(function(x){return x.cardId===id})
  if(!msgs.length)th.appendChild(el('div','dim','No notes yet.'))
  msgs.forEach(function(x){var e=el('div','item');e.appendChild(el('div','meta',x.author+(x.direct?' (direct)':'')+' · '+when(x.createdAt)));e.appendChild(el('pre',null,x.body));th.appendChild(e)});w.appendChild(th)
  var ns=el('div','sec');ns.appendChild(el('h3',null,'Add a note'))
  var t=el('textarea');t.rows=3;t.placeholder='Information for the next reader, not commands. No secrets.';t.setAttribute('aria-label','Note');ns.appendChild(t)
  var row=el('div','actions');function b(txt,fn,cls){var x=el('button',cls,txt);x.type='button';x.onclick=fn;row.appendChild(x);return x}
  var nerr=el('div','err');nerr.setAttribute('role','alert')
  function note(tool){if(!t.value.trim()){nerr.textContent='Write the note first.';t.focus();return}act(tool,{id:id,body:t.value}).then(function(){openCard(id)})}
  b('Add note',function(){note('comment')},'primary');b('Message worker (logged)',function(){note('direct')});ns.appendChild(row);ns.appendChild(nerr);w.appendChild(ns)
  var ms=el('div','sec');ms.appendChild(el('h3',null,'Status'))
  var mv=el('div','actions');function b2(txt,fn,cls){var x=el('button',cls,txt);x.type='button';x.onclick=fn;mv.appendChild(x)}
  b2(c.needsOwner?'Clear needs '+OWNER.toLowerCase():'Needs '+OWNER.toLowerCase(),function(){act('needs_owner',{id:id,needs:!c.needsOwner}).then(function(){openCard(id)})})
  ORDER.slice(0,3).forEach(function(s){if(s!==c.status)b2('Move to '+NAMES[s],function(){act('move',{id:id,status:s}).then(close)})})
  if(c.status!=='done')b2('Mark done',function(){confirmBox('Mark done?','This card will move to Done.','Mark done',function(){act('close',{id:id})})})
  ms.appendChild(mv);w.appendChild(ms)
  var ev=el('details','sec');ev.appendChild(el('summary','dim','Activity'));S.events.filter(function(e){return e.cardId===id}).forEach(function(e){ev.appendChild(el('div','meta',when(e.at)+' · '+e.actor+' · '+e.kind.replace(/_/g,' ')))});w.appendChild(ev)
  var last=el('div','actions');var del=el('button','danger ghost','Delete card');del.type='button';del.onclick=function(){confirmBox('Delete this card?','Its notes and activity are deleted with it. This cannot be undone.','Delete',function(){act('delete_card',{id:id})},true)}
  last.appendChild(del);last.appendChild(el('span','grow'));var cl=el('button',null,'Close');cl.type='button';cl.onclick=close;last.appendChild(cl);w.appendChild(last);show()}

function mount(root){
  root.textContent=''
  var bar=el('div','abbar'),needs=el('button','chip','Needs owner');needs.type='button';needs.setAttribute('aria-pressed',KEEP.needs?'true':'false')
  var empty=el('button','chip','Empty lanes');empty.type='button';empty.setAttribute('aria-pressed',KEEP.empty?'true':'false')
  var agent=el('select');agent.setAttribute('aria-label','Filter by agent');agent.appendChild(new Option('All agents',''));agent.value=KEEP.agent
  var nl=el('button',null,'New lane'),nc=el('button','primary','New card');nl.type='button';nc.type='button'
  bar.appendChild(needs);bar.appendChild(empty);bar.appendChild(agent);bar.appendChild(el('span','grow'));bar.appendChild(nl);bar.appendChild(nc)
  var msg=el('div','msgline');msg.setAttribute('role','status');msg.setAttribute('aria-live','polite');var board=el('main')
  root.appendChild(bar);root.appendChild(msg);root.appendChild(board)
  R={needs:needs,empty:empty,agent:agent,msg:msg,board:board}
  nl.onclick=laneForm;nc.onclick=function(){cardForm()}
  agent.onchange=function(){KEEP.agent=agent.value;draw()}
  empty.onclick=function(){var on=empty.getAttribute('aria-pressed')!=='true';empty.setAttribute('aria-pressed',on?'true':'false');KEEP.empty=on;draw()}
  needs.onclick=function(){var on=needs.getAttribute('aria-pressed')!=='true';needs.setAttribute('aria-pressed',on?'true':'false');KEEP.needs=on;draw()}
  draw();load()
}
setInterval(function(){if(R.board&&R.board.isConnected&&!DRAGGING&&!DLG().open)load()},10000)
window.shipwatchBoard={mount:mount}
if('serviceWorker' in navigator)navigator.serviceWorker.register('/board-sw.js',{scope:'/board',updateViaCache:'none'}).catch(function(){})
})()
`
