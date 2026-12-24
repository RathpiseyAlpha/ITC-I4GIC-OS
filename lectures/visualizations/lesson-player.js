/* The teaching-mode player: an "explainer video" made of a model and a view, for lessons taught from instead of slides.
   Taken from semaphores-lesson.html (which keeps its own copy) and extended for worked problems.

   A page has <div id="player"></div>, loads this file, calls scene() for each chapter and then startLesson().
   scene({id, short, label, title}, init, beats, view)
     id     the address: #p=2b opens it, #p=2b&b=3 its third step; the number keys go to the first id that starts with it
     init   () => a fresh model; going back rebuilds the model from here, so steps must not depend on chance or time
     beats  [{cap, more, tag, dt, do:[m=>…]}]: one caption, and the changes to the model it plays one after another;
            tag is one of TAG below ("you" stops the playing and shows a clock)
     view   m => items (boxes, code lines, arrows …) keyed by name: an item with the same key glides to its new place. */
const $=id=>document.getElementById(id);
$('player').innerHTML=
 '<div id="viewport"><div id="frame" role="region" aria-label="Lesson"><div id="kick"></div><div id="dots"></div><div id="clock" title="Time on this question"></div>'+
 '<svg id="arrows" viewBox="0 0 1280 720" aria-hidden="true"><defs id="marks"></defs></svg><div id="items"></div>'+
 '<div id="cap" aria-live="polite"><div id="capText"></div><div id="capMore" class="more"></div></div></div>'+
 '<div id="rot">Turn your phone sideways for a bigger picture.</div></div>'+
 '<div id="bar"><button id="bChPrev" title="Previous chapter">⏮</button><button id="bPrev" title="Back one step (←)">◀</button>'+
 '<button id="bPlay" class="primary" title="Play / pause (Space)">▶ Play</button><button id="bNext" title="Next step (→)">▶</button><button id="bChNext" title="Next chapter">⏭</button>'+
 '<div id="prog" title="Jump to a chapter"></div><span id="where"></span><button id="bMenu" title="All chapters">☰ Problems</button>'+
 '<button id="bVoice" aria-pressed="false" title="Read each step aloud (V)">🔈 Voice</button><span id="textSlot"></span>'+
 '<button id="bTheme" title="Light / dark"></button><button id="bFull" title="Full screen (F)">⛶</button><div id="menu" role="menu"></div></div>';
const C={acc:'var(--accent)',pa:'var(--pa)',pb:'var(--pb)',bad:'var(--bad)',ok:'var(--ok)',muted:'var(--muted)',lock:'var(--lockc)',pt:'var(--pt)',ink:'var(--ink)'};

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
const btn =(k,x,y,w,label,on,o={})=>({k,t:'btn',x,y,w,h:o.h||50,label,on,...o});
const link=(k,x,y,w,h,href,title,sub)=>({k,t:'link',x,y,w,h,href,title,sub});
const raw =(k,x,y,w,h,html,o={})=>({k,t:'raw',x,y,w,h,html,still:1,...o});
const note=(k,x,y,w,text,o={})=>({k,t:'note',x,y,w,h:o.h||52,text,...o});                       // a pill centred in a width
const letter=(k,x,y,ch,c,o={})=>({k,t:'let',x,y,w:o.s||62,h:o.s||62,ch,c,...o});
const proc=(k,x,y,name,c,o={})=>({k,t:'prc',x,y,w:o.w||42,h:o.h||30,name,c,z:6,still:1,...o});   // the marker of a process: glides along its code
const line=(k,x,y,w,h,text,o={})=>({k,t:'ln1',x,y,w,h,text,still:1,...o});

const ICON={};                                       // name -> <svg>, filled by the page

/* ---- rendering ---- */
const frame=$('frame'), layer=$('items'), svg=$('arrows');
const live=new Map(), liveA=new Map();
let instant=false;
function sigOf(sp){ return JSON.stringify(sp,(k,v)=>['x','y','w','h','on','rot','from','z','still'].includes(k)?undefined:v); }
function inner(sp){
  const tone=sp.tone||'plain';
  switch(sp.t){
    case 'box': return '<div class="bx t-'+tone+(sp.mono?' mono':'')+(sp.left?' left':'')+(sp.top?' top':'')+'"'+(sp.fs?' style="--fs:'+sp.fs+'px"':'')+'>'+(sp.icon?ICON[sp.icon]:'')+
      (sp.title!=null?'<div class="tt"'+(sp.fs?' style="font-size:'+sp.fs+'px"':'')+'>'+sp.title+'</div>':'')+(sp.sub?'<div class="sb">'+sp.sub+'</div>':'')+'</div>';
    case 'circ': return '<div class="cc t-'+tone+'"><div class="tt"'+(sp.fs?' style="font-size:'+sp.fs+'px"':'')+'>'+sp.label+'</div>'+(sp.sub?'<div class="sb">'+sp.sub+'</div>':'')+'</div>';
    case 'tok': return '<div class="tk t-'+(sp.tone||'lock')+'">'+(sp.label||'')+'</div>';
    case 'slot': return '<div class="sl t-'+tone+'">'+(sp.content||'')+(sp.idx!=null?'<i>'+sp.idx+'</i>':'')+'</div>';
    case 'txt': return '<div class="tx'+(sp.serif?' serif':'')+'" style="font-size:'+(sp.size||24)+'px;color:'+(C[sp.color]||'var(--ink)')+';text-align:'+(sp.align||'left')+';font-weight:'+(sp.weight||500)+'">'+sp.text+'</div>';
    case 'code': return '<div class="cd'+(sp.sm?' sm':'')+'" style="--cc:'+(C[sp.cc]||C.acc)+'">'+(sp.head?'<div class="h">'+sp.head+'</div>':'')+sp.lines.map((l,i)=>{
        let c=(sp.mark&&sp.mark[i])||''; if(sp.cur===i) c+=' cur'; if(sp.slp===i) c+=' slp';
        return '<div class="ln '+c+'">'+(l||' ')+'</div>'; }).join('')+'</div>';
    case 'pill': return '<div class="pl t-'+(sp.tone||'hot')+'">'+sp.text+'</div>';
    case 'sem': return '<div class="sm t-'+tone+'"><span class="n">'+sp.name+'</span><span class="v">'+sp.val+'</span>'+(sp.sub?'<span class="s">'+sp.sub+'</span>':'')+'</div>';
    case 'btn': return '<button class="sbtn" style="--pc:'+(C[sp.c]||C.acc)+'">'+sp.label+'</button>';
    case 'link': return '<a class="bx t-hot lk" href="'+sp.href+'"><div class="tt">'+sp.title+'</div><div class="sb">'+sp.sub+'</div></a>';
    case 'raw': return sp.html;
    case 'note': return '<div class="nt"><div class="pl t-'+(sp.tone||'hot')+'">'+sp.text+'</div></div>';
    case 'let': return '<div class="lt '+(sp.st||'')+'" style="--pc:'+(C[sp.c]||C.muted)+(sp.fs?';font-size:'+sp.fs+'px':'')+'">'+sp.ch+'</div>';
    case 'prc': return '<div class="prc'+(sp.zz?' zz':'')+(sp.fin?' fin':'')+'" style="--pc:'+(C[sp.c]||C.acc)+'">'+sp.name+(sp.zz?' z':'')+'</div>';
    case 'ln1': return '<div class="ln1 '+(sp.cls||'')+'" style="--fs:'+(sp.fs||19)+'px;--pc:'+(C[sp.c]||C.acc)+'">'+sp.text+'</div>';
    case 'pbox': return '<div class="pg" style="--pc:'+(C[sp.c]||C.muted)+'">'+(sp.head||'')+'</div>';
    case 'card': return '<button class="bx top t-'+tone+'"><span class="tt">'+sp.title+'</span><span class="sb">'+(sp.sub||'')+'</span></button>';
  }
  return '';
}
function draw(specs){
  const seen=new Set(), seenA=new Set();
  for(const sp of specs){
    if(!sp) continue;
    if(sp.t==='arrow'){ seenA.add(sp.k); drawArrow(sp); continue; }
    seen.add(sp.k);
    let rec=live.get(sp.k);
    const sig=sigOf(sp);
    if(!rec){
      const el=document.createElement('div'); el.className='it'+(instant||sp.from?'':' enter'); el.dataset.k=sp.k; layer.appendChild(el);
      rec={el,sig:null}; live.set(sp.k,rec);
      if(!instant&&sp.from){                        // fly in from another place (a call from its semaphore, a letter from its process)
        el.style.transform='translate('+sp.from[0]+'px,'+sp.from[1]+'px)'; if(sp.w!=null) el.style.width=sp.w+'px'; if(sp.h!=null) el.style.height=sp.h+'px';
        el.innerHTML=inner(sp); rec.sig=sig; el.getBoundingClientRect();
      } else if(!instant) requestAnimationFrame(()=>requestAnimationFrame(()=>el.classList.remove('enter')));
    }
    const el=rec.el;
    el.style.transform='translate('+sp.x+'px,'+sp.y+'px)'+(sp.rot?' rotate('+sp.rot+'deg)':'');
    el.style.zIndex=sp.z||'';
    el.style.width=sp.w!=null?sp.w+'px':''; el.style.height=sp.h!=null?sp.h+'px':'';
    if(rec.sig!==sig){
      const changed=rec.sig!==null;
      el.innerHTML=inner(sp); rec.sig=sig;
      if(changed&&!instant&&sp.t!=='code'&&!sp.still&&el.firstElementChild) el.firstElementChild.classList.add('bump');
    }
    if(sp.t==='btn'){ const b=el.querySelector('button'); b.onclick=e=>{ e.stopPropagation(); sp.on(M); paint(); e.currentTarget.blur(); }; }
    if(sp.t==='card'){ el.querySelector('button').onclick=e=>{ e.stopPropagation(); sp.on(); }; }
    if(sp.t==='link'){ el.querySelector('a').onclick=e=>e.stopPropagation(); }
  }
  for(const [k,rec] of live){ if(!seen.has(k)){ live.delete(k); if(instant) rec.el.remove(); else { rec.el.classList.add('leave'); setTimeout(()=>rec.el.remove(),480); } } }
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
$('marks').innerHTML=Object.keys(C).map(k=>'<marker id="m-'+k+'" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M0,0L10,5L0,10z" style="fill:'+C[k]+'"/></marker>').join('');

const SC=[];
const scene=(o,init,beats,view)=>SC.push({...o,init,beats,view});

let S=0, B=0, M=null, token=0, busy=false, rest=null, playing=false, holdTimer=null, voice=false;
const steps=b=>(Array.isArray(b.do)?b.do:[b.do]).filter(f=>typeof f==='function');
function paint(){ draw(SC[S].view(M)); }
/* What kind of step this is, shown next to the title so that the class always knows where it is in the method. */
const TAG={q:'The question',you:'Your turn',bad:'What goes wrong',work:'Work it out',run:'Run it',trap:'A trap',ans:'The answer',ex:'In practice'};
let clockTimer=null;
function clock(on){ clearInterval(clockTimer); const el=$('clock'); el.style.display=on?'block':'none'; if(!on) return;
  const t0=Date.now(), show=()=>{ const s=Math.floor((Date.now()-t0)/1000); el.textContent='⏱ '+Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }; show(); clockTimer=setInterval(show,1000); }
function caption(){
  const sc=SC[S], bt=sc.beats[B];
  $('kick').innerHTML='<span>'+(sc.label?sc.label+' · ':'')+sc.title+'</span>'+(bt.tag?'<span class="tag '+bt.tag+'">'+TAG[bt.tag]+'</span>':'');
  $('capText').innerHTML=bt.cap; $('capMore').innerHTML=bt.more||''; clock(bt.tag==='you');
  $('dots').innerHTML=sc.beats.map((x,i)=>'<i class="'+(i===B?'on':i<B?'past':'')+'"></i>').join('');
  $('where').textContent=(sc.short?sc.short+' · ':'')+'step '+(B+1)+' of '+sc.beats.length;
  [...$('prog').children].forEach((el,i)=>{ el.firstChild.style.width=(i<S?100:i>S?0:100*(B+1)/sc.beats.length)+'%'; });
  [...$('menu').children].forEach((el,i)=>el.classList.toggle('on',i===S));
  try{ history.replaceState(null,'','#p='+sc.id+(B?'&b='+(B+1):'')); }catch(e){}
}
function rebuild(s,b){                      // jump without animation
  token++; clearTimeout(holdTimer); busy=false; rest=null;
  if(s!==S){ instant=true; draw([]); }     // another chapter: nothing of the old picture stays (items may share a name)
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
  if(SC[S].beats[B].tag==='you'){ stop(); return; }          // the class works on paper: go on with the next click
  clearTimeout(holdTimer); const my=token;
  const wait=()=>{ if(my!==token||!playing) return; if(voice&&!speechDone){ holdTimer=setTimeout(wait,300); return; } holdTimer=setTimeout(()=>{ if(my===token&&playing) next(); }, voice?700:0); };
  holdTimer=setTimeout(wait, voice?600:holdFor());
}
function start(){ if(!busy&&SC[S].beats[B].tag==='you'){ playing=true; $('bPlay').textContent='⏸ Pause'; next(); return; }
  playing=true; $('bPlay').textContent='⏸ Pause'; if(!busy) { if(S===SC.length-1&&B===SC[S].beats.length-1) rebuild(0,0); else scheduleNext(); } }
function stop(){ playing=false; clearTimeout(holdTimer); $('bPlay').textContent='▶ Play'; }

/* ---- controls ---- */
function goTo(id,b){ const i=SC.findIndex(s=>s.id===id); if(i>=0) rebuild(i,Math.min(SC[i].beats.length-1,Math.max(0,b||0))); return i>=0; }
function fromHash(){ const h=location.hash.match(/p=(\w+)(?:&b=(\d+))?/); return h?goTo(h[1],(+h[2]||1)-1):false; }
/* call once, after the scenes */
function startLesson(){
  $('prog').innerHTML=SC.map(s=>'<div class="seg" style="flex:'+s.beats.length+'" title="'+(s.label?s.label+': ':'')+s.title+'"><i></i></div>').join('');
  [...$('prog').children].forEach((el,i)=>el.onclick=()=>rebuild(i,0));
  $('menu').innerHTML=SC.map(s=>'<button><b>'+(s.short||'·')+'</b>'+s.title+'</button>').join('');
  [...$('menu').children].forEach((el,i)=>el.onclick=()=>{ $('menu').classList.remove('open'); rebuild(i,0); });
  if(!fromHash()) rebuild(0,0);
  window.addEventListener('hashchange',fromHash);
}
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
  const k=e.key; if((k==='Enter'||k===' ')&&(tag==='button'||tag==='a')) return;
  if(k==='ArrowRight'||k==='PageDown'||k==='Enter'){ e.preventDefault(); next(); }
  else if(k==='ArrowLeft'||k==='PageUp'){ e.preventDefault(); prev(); }
  else if(k===' '){ e.preventDefault(); playing?stop():start(); }
  else if(k==='Home') rebuild(0,0); else if(k==='End') rebuild(SC.length-1,0);
  else if(k==='f'||k==='F') $('bFull').click(); else if(k==='v'||k==='V') $('bVoice').click();
  else if(/^[1-9]$/.test(k)){ const i=SC.findIndex(s=>s.id[0]===k); if(i>=0) rebuild(i,0); }
});
/* fit the 1280 x 720 frame into the viewport, like a video */
function fit(){ const vp=$('viewport'), r=vp.getBoundingClientRect(), s=Math.min((r.width-16)/1280,(r.height-16)/720);
  frame.style.transform='translate(-50%,-50%) scale('+Math.max(.1,s)+')'; }
new ResizeObserver(fit).observe($('viewport')); window.addEventListener('resize',fit); fit();
window.addEventListener('load',()=>{ const tb=document.querySelector('.textBtn'); if(tb) $('textSlot').appendChild(tb); });
