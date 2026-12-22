/* The teaching-mode player, shared by lesson pages (deadlock-lesson.html). Taken from semaphores-lesson.html, which
   keeps its own copy, with new parts for graphs, tables and bars.

   A lesson is a list of chapters: scene(title, init, beats, view). init() makes the model, a beat is a list of steps
   (functions that change the model) played one after another, and the view turns the model into items keyed by name,
   so an item that is there before and after a step glides to its new place. Going back rebuilds the chapter from its
   start, so a step may not use random numbers or the clock.
   The page has <div id="player"></div>, loads this file, defines its scenes and calls startLesson().

   Easy to miss: an item is redrawn when its data changed, but keys called x, y, w, h, on and rot are not compared
   (they only move or resize it), at any depth. Never put content under those names.
   The frame is 1280 x 720 and the caption covers everything below y = 594. */
const $=id=>document.getElementById(id);
const C={acc:'var(--accent)',pa:'var(--pa)',pb:'var(--pb)',bad:'var(--bad)',ok:'var(--ok)',muted:'var(--muted)',lock:'var(--lockc)',ink:'var(--ink)'};

/* ---- item constructors (positions in the 1280 x 720 frame) ---- */
const box =(k,x,y,w,h,o={})=>({k,t:'box',x,y,w,h,...o});
const circ=(k,cx,cy,r,label,o={})=>({k,t:'circ',x:cx-r,y:cy-r,w:2*r,h:2*r,label,...o});
const tok =(k,x,y,o={})=>({k,t:'tok',x,y,w:o.s||40,h:o.s||40,...o});
const slot=(k,x,y,w,h,content,o={})=>({k,t:'slot',x,y,w,h,content,...o});
const txt =(k,x,y,w,text,o={})=>({k,t:'txt',x,y,w,h:o.h||null,text,...o});
const code=(k,x,y,w,lines,o={})=>({k,t:'code',x,y,w,h:null,lines,...o});
const pill=(k,x,y,text,o={})=>({k,t:'pill',x,y,w:null,h:null,text,...o});
const sem =(k,x,y,name,val,o={})=>({k,t:'sem',x,y,w:o.w||170,h:o.h||70,name,val,...o});
const arr =(k,pts,o={})=>({k,t:'arrow',pts,...o});
const link=(k,x,y,w,h,href,title,sub)=>({k,t:'link',x,y,w,h,href,title,sub});
/* a resource type centred on (cx, cy): one dot for each instance, filled when it is held (held = list of dot numbers).
   low: the name goes under the dots, for a resource whose arrows leave upwards */
const res =(k,cx,cy,name,inst,held,o={})=>{ const gap=o.gap||34, wide=o.wide||Math.max(104,34+inst*gap), tall=o.tall||84;
  return {k,t:'res',x:cx-wide/2,y:cy-tall/2,w:wide,h:tall,cx,cy,wide,tall,gap,name,inst,held,still:true,...o}; };
const dotAt=(r,i)=>[r.cx+(i-(r.inst-1)/2)*r.gap, r.cy+(r.low?-9:9)];
/* a graph edge from point a to point b; kind: req (dashed), asg (solid), claim (dotted). Same key, other ends: it turns round. */
const edge=(k,a,b,kind,o={})=>({k,t:'edge',a,b,kind,...o});
const legend=(k,x,y,kinds)=>({k,t:'leg',x,y,w:null,h:null,kinds,still:true});
/* tables of numbers. rows[i] = null: not filled in yet. rt = tone of each row, ct = tone of a cell by "row,column", mk = mark after a name */
const mat =(k,x,y,title,cols,names,rows,o={})=>{ const nw=o.nw||70, cw=o.cw||60, rh=o.rh||44; return {k,t:'mat',x,y,w:nw+cols.length*cw,h:28+38+names.length*rh,title,cols,names,rows,nw,rh,still:true,...o}; };
const vec =(k,x,y,w,name,v,o={})=>({k,t:'vec',x,y,w,h:o.tall||78,name,v,...o});
const tbl =(k,x,y,w,h,cw,head,rows)=>({k,t:'tbl',x,y,w,h,cw,head,rows,still:true});
const bar =(k,x,y,name,max,hold,o={})=>{ const unit=o.unit||36; return {k,t:'bar',x,y,w:62+unit*Math.max(max,1),h:o.tall||60,name,max,hold,unit,still:true,...o}; };

const ICON={
  printer:'<svg viewBox="0 0 48 48"><rect x="12" y="6" width="24" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="3"/><rect x="5" y="17" width="38" height="18" rx="5" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="3"/><rect x="13" y="29" width="22" height="13" rx="2" fill="var(--panel)" stroke="currentColor" stroke-width="3"/></svg>',
  lock:'<svg viewBox="0 0 48 48"><rect x="10" y="21" width="28" height="21" rx="5" fill="var(--lockc)"/><path d="M16 21 V14 Q24 3 32 14 V21" fill="none" stroke="var(--lockc)" stroke-width="5"/></svg>',
  open:'<svg viewBox="0 0 48 48"><rect x="10" y="21" width="28" height="21" rx="5" fill="var(--s6)"/><path d="M16 21 V14 Q24 3 32 12" fill="none" stroke="var(--s6)" stroke-width="5"/></svg>'
};

/* ---- the lesson: chapters ---- */
const SC=[];
const scene=(title,init,beats,view)=>SC.push({title,init,beats,view});
const sub=s=>'<sub>'+s+'</sub>';
const TOP=(t,h)=>'<span style="display:block;font:700 14px var(--sans);letter-spacing:.12em;color:var(--accent);margin-bottom:6px">'+t+'</span>'+h;
/* the chapters that serve goal k, as "Ch 4-6, 9" */
function chaptersFor(k){ const a=SC.map((s,i)=>(s.obj||[]).includes(k)?i+1:0).filter(Boolean); const parts=[]; let st=null, pv=null;
  a.forEach(n=>{ if(st===null){ st=n; pv=n; } else if(n===pv+1) pv=n; else { parts.push(st===pv?''+st:st+'–'+pv); st=n; pv=n; } });
  if(st!==null) parts.push(st===pv?''+st:st+'–'+pv); return 'Ch '+parts.join(', '); }
/* obj = {chapter title: [goals]}; ex = {chapter title: {title, cap, more, do, dt, view(m)}}, the "In practice" step at its end */
function finishChapters(obj,ex){
  for(const sc of SC){ sc.obj=obj[sc.title]||null; const e=ex[sc.title]; if(!e) continue;
    sc.beats.push({cap:e.cap, more:e.more, dt:e.dt, ex:true, do:[m=>{ m.__ex=true; if(e.do) e.do[0](m); }].concat((e.do||[]).slice(1))});
    const base=sc.view; sc.view=m=>m.__ex?[txt('exh',36,56,1200,'<span style="color:var(--accent);letter-spacing:.08em">IN PRACTICE</span> · '+e.title,{size:28,weight:800}), ...e.view(m)]:base(m); }
}

/* ======================================================================================
   PLAYER
   ====================================================================================== */
const PLAYER_HTML=`  <div id="viewport">
    <div id="frame" role="region" aria-label="Lesson">
      <div id="kick"></div><div id="dots"></div>
      <svg id="arrows" viewBox="0 0 1280 720" aria-hidden="true"><defs id="marks"></defs></svg>
      <div id="items"></div>
      <svg id="edges" viewBox="0 0 1280 720" aria-hidden="true"></svg>
      <div id="cap" aria-live="polite"><div id="capText"></div><div id="capMore" class="more"></div></div>
    </div>
    <div id="rot">Turn your phone sideways for a bigger picture.</div>
  </div>
  <div id="bar">
    <button id="bChPrev" title="Previous chapter (Home)">⏮</button>
    <button id="bPrev" title="Back one step (←)">◀</button>
    <button id="bPlay" class="primary" title="Play / pause (Space)">▶ Play</button>
    <button id="bNext" title="Next step (→)">▶</button>
    <button id="bChNext" title="Next chapter">⏭</button>
    <div id="prog" title="Jump to a chapter"></div>
    <span id="where"></span>
    <button id="bMenu" title="Chapters">☰ Chapters</button>
    <button id="bVoice" aria-pressed="false" title="Read each step aloud (V)">🔈 Voice</button>
    <span id="textSlot"></span>
    <button id="bTheme" title="Light / dark"></button>
    <button id="bFull" title="Full screen (F)">⛶</button>
    <div id="menu" role="menu"></div>
  </div>`;
function startLesson(){
if(typeof document==='undefined') return;              // the test in tools/ loads the chapters without a page
$('player').innerHTML=PLAYER_HTML;
const frame=$('frame'), layer=$('items'), svg=$('arrows'), esvg=$('edges');
const live=new Map(), liveA=new Map(), liveE=new Map();
const calm=window.matchMedia&&matchMedia('(prefers-reduced-motion:reduce)').matches;
let instant=false;
$('marks').innerHTML=Object.keys(C).map(k=>'<marker id="m-'+k+'" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0L10,5L0,10z" style="fill:'+C[k]+'"/></marker>').join('');
function sigOf(sp){ return JSON.stringify(sp,(k,v)=>['x','y','w','h','on','rot'].includes(k)?undefined:v); }
function inner(sp){
  const tone=sp.tone||'plain';
  switch(sp.t){
    case 'box': return '<div class="bx t-'+tone+(sp.mono?' mono':'')+(sp.left?' left':'')+(sp.top?' top':'')+'"'+(sp.fs?' style="--fs:'+sp.fs+'px"':'')+'>'+(sp.icon?ICON[sp.icon]:'')+
      (sp.title!=null?'<div class="tt"'+(sp.fs?' style="font-size:'+sp.fs+'px"':'')+'>'+sp.title+'</div>':'')+(sp.sub?'<div class="sb">'+sp.sub+'</div>':'')+'</div>';
    case 'circ': return '<div class="cc t-'+tone+'"><div class="tt"'+(sp.fs?' style="font-size:'+sp.fs+'px"':'')+'>'+sp.label+'</div>'+(sp.sub?'<div class="sb">'+sp.sub+'</div>':'')+'</div>';
    case 'tok': return '<div class="tk t-'+(sp.tone||'lock')+'">'+(sp.label||'')+'</div>';
    case 'slot': return '<div class="sl t-'+tone+'">'+(sp.content||'')+(sp.idx!=null?'<i>'+sp.idx+'</i>':'')+'</div>';
    case 'txt': return '<div class="tx'+(sp.serif?' serif':'')+'" style="font-size:'+(sp.size||24)+'px;color:'+(C[sp.color]||'var(--ink)')+';text-align:'+(sp.align||'left')+';font-weight:'+(sp.weight||500)+'">'+sp.text+'</div>';
    case 'code': return '<div class="cd'+(sp.sm?' small':'')+'" style="--cc:'+(C[sp.cc]||C.acc)+'">'+(sp.head?'<div class="h">'+sp.head+'</div>':'')+sp.lines.map((l,i)=>{
        let c=(sp.mark&&sp.mark[i])||''; if(sp.cur===i) c+=' cur'; if(sp.slp===i) c+=' slp';
        return '<div class="ln '+c+'">'+(l||' ')+'</div>'; }).join('')+'</div>';
    case 'res': { let d=''; for(let i=0;i<sp.inst;i++) d+='<i class="d'+(sp.held.includes(i)?' on':'')+'" style="left:'+(dotAt(sp,i)[0]-sp.cx+sp.wide/2-3)+'px;top:'+(sp.tall/2+(sp.low?-9:9)-3)+'px"></i>';
      return '<div class="rs t-'+tone+'"><div class="n"'+(sp.low?' style="top:auto;bottom:7px"':'')+'>'+sp.name+'</div>'+d+'</div>'; }
    case 'leg': { const s={req:['var(--pb)','10 8','waits for (request)'],asg:['var(--pa)','','is held by (assignment)'],claim:['var(--muted)','1 9','may ask later (claim)']};
      return '<div class="leg">'+sp.kinds.map(k=>'<span><svg viewBox="0 0 58 14"><path d="M3,7 H46" style="stroke:'+s[k][0]+';stroke-dasharray:'+(s[k][1]||'none')+'"/><path d="M45,2 L55,7 L45,12z" style="fill:'+s[k][0]+';stroke:none"/></svg>'+s[k][2]+'</span>').join('')+'</div>'; }
    case 'mat': { const c=sp.cols.length; let g='<div class="h"></div>'+sp.cols.map(q=>'<div class="h">'+q+'</div>').join('');
      sp.names.forEach((n,i)=>{ const rt=sp.rows&&sp.rows[i]?(sp.rt&&sp.rt[i]?' r-'+sp.rt[i]:''):'';
        g+='<div class="nm'+rt+'">'+n+(sp.mk&&sp.mk[i]?' <span>'+sp.mk[i]+'</span>':'')+'</div>'+sp.cols.map((q,j)=>{ const cell=sp.rows[i]?sp.rows[i][j]:'', ct=sp.ct&&sp.ct[i+','+j]; return '<div class="'+(ct?'c-'+ct:rt)+'">'+cell+'</div>'; }).join(''); });
      return '<div class="mt'+(sp.ghost?' ghost':'')+(sp.dim?' dim':'')+'"><div class="cap">'+sp.title+'</div><div class="g" style="grid-template-columns:'+sp.nw+'px repeat('+c+',1fr);grid-template-rows:34px repeat('+sp.names.length+','+sp.rh+'px)">'+g+'</div></div>'; }
    case 'vec': return '<div class="vc t-'+tone+'"><span class="n">'+sp.name+(sp.sub?'<small>'+sp.sub+'</small>':'')+'</span><span class="v">'+sp.v.map((q,i)=>'<b>'+(sp.cols?'<i>'+sp.cols[i]+'</i>':'')+q+'</b>').join('')+'</span></div>';
    case 'tbl': return '<table class="tb"><colgroup>'+sp.cw.map(q=>'<col style="width:'+q+'%">').join('')+'</colgroup><tr>'+sp.head.map(q=>'<th>'+q+'</th>').join('')+'</tr>'+sp.rows.map(r=>'<tr>'+r.map(q=>'<td>'+q+'</td>').join('')+'</tr>').join('')+'</table>';
    case 'bar': { let u=''; for(let i=0;i<sp.max;i++) u+='<u class="'+(sp.free?'f':i<sp.hold?'a':'q')+'" style="width:'+sp.unit+'px"></u>';
      return '<div class="br t-'+(tone==='done'?'done':'none')+'"><div class="n">'+sp.name+'</div>'+(sp.max?'<div class="b">'+u+'</div>':'')+'</div>'; }
    case 'pill': return '<div class="pl t-'+(sp.tone||'hot')+'">'+sp.text+'</div>';
    case 'sem': return '<div class="sm t-'+tone+'"><span class="n">'+sp.name+'</span><span class="v">'+sp.val+'</span>'+(sp.sub?'<span class="s">'+sp.sub+'</span>':'')+'</div>';
    case 'link': return '<a class="bx t-hot lk" href="'+sp.href+'"><div class="tt">'+sp.title+'</div><div class="sb">'+sp.sub+'</div></a>';
  }
  return '';
}
function draw(specs){
  const seen=new Set(), seenA=new Set(), seenE=new Set();
  for(const sp of specs){
    if(!sp) continue;
    if(sp.t==='edge'){ seenE.add(sp.k); drawEdge(sp); continue; }
    if(sp.t==='arrow'){ seenA.add(sp.k); drawArrow(sp); continue; }
    seen.add(sp.k);
    let rec=live.get(sp.k);
    const sig=sigOf(sp);
    if(!rec){
      const el=document.createElement('div'); el.className='it'+(instant?'':' enter'); el.dataset.k=sp.k; layer.appendChild(el);
      rec={el,sig:null}; live.set(sp.k,rec);
      if(!instant) requestAnimationFrame(()=>requestAnimationFrame(()=>el.classList.remove('enter')));
    }
    const el=rec.el;
    el.style.transform='translate('+sp.x+'px,'+sp.y+'px)'+(sp.rot?' rotate('+sp.rot+'deg)':'');
    el.style.width=sp.w!=null?sp.w+'px':''; el.style.height=sp.h!=null?sp.h+'px':'';
    if(rec.sig!==sig){
      const changed=rec.sig!==null;
      el.innerHTML=inner(sp); rec.sig=sig;
      if(changed&&!instant&&sp.t!=='code'&&!sp.still&&el.firstElementChild) el.firstElementChild.classList.add('bump');
    }
    if(sp.t==='link'){ el.querySelector('a').onclick=e=>e.stopPropagation(); }
  }
  for(const [k,rec] of live){ if(!seen.has(k)){ live.delete(k); if(instant) rec.el.remove(); else { rec.el.classList.add('leave'); setTimeout(()=>rec.el.remove(),480); } } }
  for(const [k,r] of liveE){ if(!seenE.has(k)){ liveE.delete(k); r.gone=true; if(instant) r.g.remove(); else { r.g.style.transition='opacity .45s'; r.g.style.opacity=0; setTimeout(()=>r.g.remove(),500); } } }
  for(const [k,p] of liveA){ if(!seenA.has(k)){ liveA.delete(k); if(instant) p.remove(); else { p.style.opacity=0; setTimeout(()=>p.remove(),500); } } }
}
function pathOf(sp){
  const P=sp.pts;
  if(sp.curve&&P.length===2){ const [a,b]=P; const v=sp.curve==='v';
    const d=v?Math.abs(b[1]-a[1])/2:Math.abs(b[0]-a[0])/2;
    return v?'M'+a+' C'+a[0]+','+(a[1]+Math.sign(b[1]-a[1])*d)+' '+b[0]+','+(b[1]-Math.sign(b[1]-a[1])*d)+' '+b:
             'M'+a+' C'+(a[0]+Math.sign(b[0]-a[0])*d)+','+a[1]+' '+(b[0]-Math.sign(b[0]-a[0])*d)+','+b[1]+' '+b; }
  return 'M'+P.map(p=>p.join(',')).join(' L');
}
function drawArrow(sp){
  const d=pathOf(sp), col=sp.c||'acc';
  let p=liveA.get(sp.k);
  const fresh=!p;
  if(fresh){ p=document.createElementNS('http://www.w3.org/2000/svg','path'); svg.appendChild(p); liveA.set(sp.k,p); }
  p.setAttribute('d',d); p.style.stroke=C[col]; p.style.strokeWidth=sp.wd||4;
  p.setAttribute('marker-end',sp.head===false?'':'url(#m-'+col+')');
  if(sp.dash){ p.style.strokeDasharray='12 9'; p.style.strokeDashoffset=0; if(fresh&&!instant){ p.style.opacity=0; requestAnimationFrame(()=>requestAnimationFrame(()=>p.style.opacity=1)); } else p.style.opacity=1; }
  else if(fresh&&!instant){ const L=p.getTotalLength(); p.style.strokeDasharray=L; p.style.strokeDashoffset=L; p.getBoundingClientRect();
    requestAnimationFrame(()=>{ p.style.strokeDashoffset=0; setTimeout(()=>{ if(liveA.get(sp.k)===p) p.style.strokeDasharray='none'; },950); }); }
  else if(fresh||!p.style.strokeDasharray.includes(' ')){ p.style.strokeDasharray='none'; p.style.opacity=1; }
}
/* A graph edge is drawn from its middle, length and angle, so when its ends change it turns round instead of jumping. */
const EDGE={req:['pb','13 10'],asg:['pa','none'],claim:['muted','1 11']};
const poseOf=sp=>{ const [a,b]=[sp.a,sp.b]; return {mx:(a[0]+b[0])/2,my:(a[1]+b[1])/2,len:Math.hypot(b[0]-a[0],b[1]-a[1]),ang:Math.atan2(b[1]-a[1],b[0]-a[0])}; };
function drawEdge(sp){
  let r=liveE.get(sp.k); const to=poseOf(sp), fresh=!r;
  if(fresh){ const NS='http://www.w3.org/2000/svg', g=document.createElementNS(NS,'g'), p=document.createElementNS(NS,'path'), q=document.createElementNS(NS,'path');
    g.append(p,q); q.style.stroke='none'; esvg.appendChild(g); r={g,p,q,at:to,run:0}; liveE.set(sp.k,r);
    if(!instant){ g.style.opacity=0; g.style.transition='opacity .45s'; requestAnimationFrame(()=>requestAnimationFrame(()=>g.style.opacity=1)); } }
  const [c,dash]=EDGE[sp.kind], col=C[sp.c||c];
  const paintAt=o=>{ const dx=Math.cos(o.ang), dy=Math.sin(o.ang), h=o.len/2, x2=o.mx+dx*h, y2=o.my+dy*h, s=17, bx=x2-dx*s, by=y2-dy*s;
    r.p.setAttribute('d','M'+(o.mx-dx*h)+','+(o.my-dy*h)+' L'+(bx+dx*3)+','+(by+dy*3)); r.q.setAttribute('d','M'+x2+','+y2+' L'+(bx-dy*8)+','+(by+dx*8)+' L'+(bx+dy*8)+','+(by-dx*8)+'z'); r.at=o; };
  const dress=()=>{ r.p.style.stroke=col; r.p.style.strokeDasharray=dash; r.p.style.strokeWidth=sp.wd||4.5; r.q.style.fill=col; };
  const my=++r.run;
  if(fresh||instant||calm){ dress(); paintAt(to); return; }
  const from=r.at; let turn=to.ang-from.ang; while(turn>Math.PI) turn-=2*Math.PI; while(turn<=-Math.PI) turn+=2*Math.PI;
  if(Math.abs(turn)<1e-3&&Math.abs(to.mx-from.mx)+Math.abs(to.my-from.my)+Math.abs(to.len-from.len)<.5){ dress(); paintAt(to); return; }
  const t0=performance.now(), D=750; let half=false;
  const tick=now=>{ if(r.run!==my||r.gone) return; const u=Math.min(1,Math.max(0,(now-t0)/D)), e=u<.5?2*u*u:1-Math.pow(-2*u+2,2)/2;
    if(!half&&u>=.5){ half=true; dress(); }
    paintAt(u>=1?to:{mx:from.mx+(to.mx-from.mx)*e,my:from.my+(to.my-from.my)*e,len:from.len+(to.len-from.len)*e,ang:from.ang+turn*e}); if(u<1) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setTimeout(()=>{ if(r.run===my&&!r.gone){ r.run++; dress(); paintAt(to); } },D+150);   // a hidden tab draws no frames: still end in the right place
}

let S=0, B=0, M=null, token=0, busy=false, rest=null, playing=false, holdTimer=null, voice=false;
const steps=b=>(Array.isArray(b.do)?b.do:[b.do]).filter(f=>typeof f==='function');
function paint(){ draw(SC[S].view(M)); }
function caption(){
  const sc=SC[S], bt=sc.beats[B];
  $('kick').textContent='Chapter '+(S+1)+' · '+sc.title+(bt.ex?' · in practice':sc.obj?' · goal '+sc.obj.join(' and '):'');
  $('capText').innerHTML=bt.cap; $('capMore').innerHTML=bt.more||'';
  $('dots').innerHTML=sc.beats.map((x,i)=>'<i class="'+(i===B?'on':i<B?'past':'')+'"></i>').join('');
  const total=SC.reduce((a,s)=>a+s.beats.length,0), done=SC.slice(0,S).reduce((a,s)=>a+s.beats.length,0)+B+1;
  $('where').textContent='Ch '+(S+1)+'/'+SC.length+' · '+done+'/'+total;
  [...$('prog').children].forEach((el,i)=>{ el.firstChild.style.width=(i<S?100:i>S?0:100*(B+1)/sc.beats.length)+'%'; });
  [...$('menu').children].forEach((el,i)=>el.classList.toggle('on',i===S));
  try{ history.replaceState(null,'','#ch='+(S+1)+'&b='+(B+1)); }catch(e){}
}
function rebuild(s,b){                      // jump without animation
  token++; clearTimeout(holdTimer); busy=false; rest=null;
  S=s; B=b; M=SC[S].init(); for(let i=0;i<=b;i++) steps(SC[S].beats[i]).forEach(f=>f(M));
  instant=true; frame.classList.add('instant'); paint(); frame.getBoundingClientRect(); instant=false;
  requestAnimationFrame(()=>frame.classList.remove('instant'));
  caption(); speak(); if(playing) scheduleNext();
}
function play(s,b){                         // play beat b of scene s, step by step
  const my=++token; clearTimeout(holdTimer);
  if(s!==S){ S=s; M=SC[S].init(); instant=true; frame.classList.add('instant'); draw([]); instant=false; frame.classList.remove('instant'); }
  B=b; caption(); speak();
  const bt=SC[S].beats[B], st=steps(bt), dt=bt.dt||800;
  busy=true; let i=0;
  rest=()=>{ token++; while(i<st.length){ st[i](M); i++; } paint(); busy=false; rest=null; if(playing) scheduleNext(); };
  const run=()=>{ if(my!==token) return; st[i](M); paint(); i++;
    if(i<st.length) setTimeout(run, dt); else { busy=false; rest=null; if(playing) scheduleNext(); } };
  if(st.length) setTimeout(run, s===S&&b===0?120:60); else { paint(); busy=false; if(playing) scheduleNext(); }
}
function next(){ if(busy&&rest){ rest(); return; } const sc=SC[S]; if(B+1<sc.beats.length) play(S,B+1); else if(S+1<SC.length) play(S+1,0); else stop(); }
function prev(){ if(B>0) rebuild(S,B-1); else if(S>0) rebuild(S-1,SC[S-1].beats.length-1); }
function plain(h){ const d=document.createElement('div'); d.innerHTML=h; return d.textContent.replace(/\s+/g,' ').trim(); }
function holdFor(){ const bt=SC[S].beats[B]; if(bt.hold) return bt.hold; let n=plain(bt.cap).length; if(!vizText.lite()) n+=plain(bt.more||'').length*0.6; return Math.min(9000,Math.max(3000,1400+n*45)); }
let speechDone=true;
function speak(){
  if(!voice||!window.speechSynthesis) return;
  speechSynthesis.cancel(); const bt=SC[S].beats[B];
  const u=new SpeechSynthesisUtterance(plain(bt.cap)+(vizText.lite()||!bt.more?'':' '+plain(bt.more)));
  u.lang='en-GB'; u.rate=1; speechDone=false; u.onend=()=>{ speechDone=true; }; speechSynthesis.speak(u);
}
function scheduleNext(){
  clearTimeout(holdTimer); const my=token;
  const wait=()=>{ if(my!==token||!playing) return; if(voice&&!speechDone){ holdTimer=setTimeout(wait,300); return; } holdTimer=setTimeout(()=>{ if(my===token&&playing) next(); }, voice?700:0); };
  holdTimer=setTimeout(wait, voice?600:holdFor());
}
function start(){ playing=true; $('bPlay').textContent='⏸ Pause'; if(!busy) { if(S===SC.length-1&&B===SC[S].beats.length-1) rebuild(0,0); else scheduleNext(); } }
function stop(){ playing=false; clearTimeout(holdTimer); $('bPlay').textContent='▶ Play'; }

/* ---- controls ---- */
$('prog').innerHTML=SC.map((s,i)=>'<div class="seg" style="flex:'+s.beats.length+'" title="'+(i+1)+'. '+s.title+'"><i></i></div>').join('');
[...$('prog').children].forEach((el,i)=>el.onclick=()=>rebuild(i,0));
$('menu').innerHTML=SC.map((s,i)=>'<button><b>'+(i+1)+'</b>'+s.title+'</button>').join('');
[...$('menu').children].forEach((el,i)=>el.onclick=()=>{ $('menu').classList.remove('open'); rebuild(i,0); });
$('bMenu').onclick=e=>{ e.stopPropagation(); $('menu').classList.toggle('open'); };
document.addEventListener('click',()=>$('menu').classList.remove('open'));
$('bNext').onclick=()=>next(); $('bPrev').onclick=()=>prev();
$('bChNext').onclick=()=>{ if(S+1<SC.length) rebuild(S+1,0); }; $('bChPrev').onclick=()=>rebuild(B>0?S:Math.max(0,S-1),0);
$('bPlay').onclick=()=>playing?stop():start();
frame.addEventListener('click',e=>{ if(e.target.closest('button,a')) return; next(); });
$('bVoice').onclick=()=>{ voice=!voice; $('bVoice').setAttribute('aria-pressed',voice); $('bVoice').textContent=voice?'🔊 Voice':'🔈 Voice'; if(voice) speak(); else if(window.speechSynthesis) speechSynthesis.cancel(); };
if(!window.speechSynthesis) $('bVoice').style.display='none';
const player=$('player');
$('bFull').onclick=()=>{ document.fullscreenElement?document.exitFullscreen():(player.requestFullscreen||player.webkitRequestFullscreen).call(player); };
function themeLabel(){ $('bTheme').textContent=document.documentElement.getAttribute('data-theme')==='light'?'☾ Dark':'☀ Light'; }
$('bTheme').onclick=()=>{ const r=document.documentElement, t=r.getAttribute('data-theme')==='light'?'dark':'light'; if(t==='light') r.setAttribute('data-theme','light'); else r.removeAttribute('data-theme'); try{localStorage.setItem('os-theme',t);}catch(e){} themeLabel(); };
themeLabel();
document.addEventListener('keydown',e=>{
  const tag=(e.target.tagName||'').toLowerCase(); if(tag==='input'||tag==='textarea'||e.ctrlKey||e.metaKey||e.altKey) return;
  const k=e.key;
  if(k==='ArrowRight'||k==='PageDown'||k==='Enter'){ e.preventDefault(); next(); }
  else if(k==='ArrowLeft'||k==='PageUp'){ e.preventDefault(); prev(); }
  else if(k===' '){ e.preventDefault(); playing?stop():start(); }
  else if(k==='Home') rebuild(0,0); else if(k==='End') rebuild(SC.length-1,0);
  else if(k==='f'||k==='F') $('bFull').click(); else if(k==='v'||k==='V') $('bVoice').click();
  else if(/^[1-9]$/.test(k)&&+k<=SC.length) rebuild(+k-1,0);
});
/* fit the 1280 x 720 frame into the viewport, like a video */
function fit(){ const vp=$('viewport'), r=vp.getBoundingClientRect(), s=Math.min((r.width-16)/1280,(r.height-16)/720);
  frame.style.transform='translate(-50%,-50%) scale('+Math.max(.1,s)+')'; }
new ResizeObserver(fit).observe($('viewport')); window.addEventListener('resize',fit); fit();
window.addEventListener('textmodechange',()=>{ /* the frame's "more" line follows the switch through CSS */ });
window.addEventListener('load',()=>{ const tb=document.querySelector('.textBtn'); if(tb) $('textSlot').appendChild(tb); });
/* start where the address says (#ch=3&b=2), else at the beginning */
(function(){ const h=location.hash.match(/ch=(\d+)(?:&b=(\d+))?/); let s=0,b=0;
  if(h){ s=Math.min(SC.length-1,Math.max(0,+h[1]-1)); b=Math.min(SC[s].beats.length-1,Math.max(0,(+h[2]||1)-1)); }
  rebuild(s,b); })();
return {go:rebuild, next, chapters:SC};                // used by the browser check
}
