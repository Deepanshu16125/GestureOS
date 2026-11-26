import {features,classify,signInfo,signFeatures,indexPen,pinchRatio,Smoother,EMA,fingerDebug,plausibleHand} from './gestures.js?v=11';
import {KNN} from './knn.js?v=11';
import {BridgeClient} from './bridge.js?v=11';
import {OneEuro2D,PinchFSM,mapInner} from './filters.js?v=11';
const $=id=>document.getElementById(id);
const video=$('video'),ov=$('overlay'),octx=ov.getContext('2d');
let landmarker=null,mode='cursor',running=false,lastVideoTime=-1;
const smoother=new Smoother(250),knn=new KNN(),signKnn=new KNN('gestureos_sign_v1');
// Shared cursor pipeline: inner-70% mapping -> One Euro filter -> pinch FSM (hysteresis + 200 ms lookback).
const cursorF=new OneEuro2D(1.0,0.007),pinch=new PinchFSM({close:0.38,open:0.52,lookbackMs:150,debounceMs:250});
const FREEZE_MS=220;let freezeUntil=0,frozenPos=null;
let curPos=null,pinchEv=[];
let fpsNow=30;const adapt=()=>Math.min(3,Math.max(1,30/Math.max(1,fpsNow)));
const tune=()=>{cursorF.set(+$('minCutoff').value*adapt(),+$('beta').value);$('minCutoffV').textContent=(+$('minCutoff').value).toFixed(2);$('betaV').textContent=(+$('beta').value).toFixed(3);};
['minCutoff','beta'].forEach(id=>$(id).oninput=tune);tune();
const EMO={open_palm:'🖐 Open Palm',fist:'✊ Fist',point:'☝️ Point',pinch:'🤏 Pinch',thumbs_up:'👍 Thumbs Up',thumbs_down:'👎 Thumbs Down',peace:'✌️ Peace',rock:'🤘 Rock',unknown:'❔ Unknown',none:'— No hand'};
const log=m=>{const li=document.createElement('li');li.textContent=new Date().toLocaleTimeString()+'  '+m;$('log').prepend(li);while($('log').children.length>40)$('log').lastChild.remove();};
// Tabs
document.querySelectorAll('#tabs button').forEach(b=>b.onclick=()=>{document.querySelectorAll('#tabs button').forEach(x=>x.classList.remove('active'));b.classList.add('active');if(b.dataset.mode!==mode&&typeof pauseOS==='function')pauseOS('mode change');mode=b.dataset.mode;document.body.classList.toggle('drawer-open',mode==='train');document.querySelectorAll('.mode').forEach(m=>m.classList.add('hidden'));$('mode-'+mode).classList.remove('hidden');log('Mode → '+mode);});
// Layout: split (default) or stack (?layout=stack)
const setLayout=l=>{document.body.classList.toggle('stack',l==='stack');$('layoutBtn').querySelector('b').textContent=l==='stack'?'STACK':'SPLIT';
  const u=new URL(location.href);if(l==='stack')u.searchParams.set('layout','stack');else u.searchParams.delete('layout');history.replaceState(null,'',u);};
setLayout(new URLSearchParams(location.search).get('layout')==='stack'?'stack':'split');
$('layoutBtn').onclick=()=>setLayout(document.body.classList.contains('stack')?'split':'stack');
// Drawer (trainer) + bezel clocks
const tab=m=>document.querySelector(`#tabs button[data-mode="${m}"]`).click();
$('drawerBtn').onclick=()=>tab(mode==='train'?'cursor':'train');$('drawerClose').onclick=()=>tab('cursor');
const t0Page=performance.now();let frameCt=0;
setInterval(()=>{const t=(performance.now()-t0Page)/1000,p=n=>String(Math.floor(n)).padStart(2,'0');$('tc').textContent=`${p(t/3600)}:${p(t/60%60)}:${p(t%60)}:${p(t*24%24)}`;},1000/24);
const NAME=g=>g==='none'?'NO HAND':String(g).replace(/_/g,' ').toUpperCase();
// Start
$('startBtn').onclick=async()=>{
  if(running)return;$('camMsg').textContent='Loading MediaPipe model…';
  try{
    const {HandLandmarker,FilesetResolver}=await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
    const fs=await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
    const opts=d=>({baseOptions:{modelAssetPath:'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',delegate:d},runningMode:'VIDEO',numHands:+($('numHands').value||1),minHandDetectionConfidence:.7,minHandPresenceConfidence:.7,minTrackingConfidence:.6});
    try{landmarker=await HandLandmarker.createFromOptions(fs,opts('GPU'));}catch{landmarker=await HandLandmarker.createFromOptions(fs,opts('CPU'));}
    const [cw,ch]=($('camRes').value||'640x480').split('x').map(Number);
    video.srcObject=await navigator.mediaDevices.getUserMedia({video:{width:cw,height:ch,frameRate:{ideal:30}}});
    await video.play();running=true;$('camMsg').style.display='none';$('startBtn').textContent='Camera live';log('Camera + model ready');requestAnimationFrame(loop);
  }catch(e){$('camMsg').textContent='Error: '+e.message+' (needs a webcam, internet for the first model load, and HTTPS or localhost)';}
};
// Perf
let frames=0,fpsT=performance.now(),fpsHist=[];
function perf(lat){frames++;const n=performance.now();$('lat').textContent=lat.toFixed(1)+' ms';
  if(n-fpsT>=500){const f=frames*1000/(n-fpsT);frames=0;fpsT=n;$('fps').textContent=f.toFixed(0);fpsNow=f;tune();$('lowFps').classList.toggle('on',f<12);fpsHist.push(f);if(fpsHist.length>52)fpsHist.shift();drawChart();}}
function drawChart(){const c=$('fpsChart'),x=c.getContext('2d');x.clearRect(0,0,c.width,c.height);x.strokeStyle='#8C8F7F';x.lineWidth=1;x.beginPath();
  fpsHist.forEach((f,i)=>{const px=i*(c.width/51),py=c.height-1-Math.min(f,60)/60*(c.height-2);i?x.lineTo(px,py):x.moveTo(px,py);});x.stroke();}
const CONN=[[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],[9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
function drawHand(lm){const W=ov.width,H=ov.height;octx.strokeStyle='#9AA87A';octx.lineWidth=Math.max(1,W/640);
  for(const [a,b] of CONN){octx.beginPath();octx.moveTo(lm[a].x*W,lm[a].y*H);octx.lineTo(lm[b].x*W,lm[b].y*H);octx.stroke();}
  for(const p of lm){octx.beginPath();octx.arc(p.x*W,p.y*H,2,0,7);octx.fillStyle='#C9D3A6';octx.fill();}}
let prevG='none',prevRaw=null;
function loop(){
  if(!running)return;
  if(video.currentTime!==lastVideoTime){lastVideoTime=video.currentTime;frameCt++;$('frameCt').textContent=String(frameCt).padStart(6,'0');
    ov.width=video.videoWidth;ov.height=video.videoHeight;
    const t0=performance.now(),src=$('normLight')&&$('normLight').checked?normFrame():video,res=landmarker.detectForVideo(src,t0),lat=performance.now()-t0;perf(lat);
    processHands(res.landmarks||[],(res.handedness||res.handednesses||[]).map(h=>h&&h[0]?h[0].score:1));
  }
  requestAnimationFrame(loop);
}
// Lighting normalisation: measure mean brightness / contrast on a tiny copy, then redraw the frame with a CSS filter
// so a dark or half-lit hand reaches the model with usable contrast. Works offline, ~1 ms.
const nc=document.createElement('canvas'),nctx=nc.getContext('2d',{willReadFrequently:true}),probe=document.createElement('canvas');probe.width=32;probe.height=24;
const pctx=probe.getContext('2d',{willReadFrequently:true});let lightB=1,lightC=1,lightT=0;
function normFrame(){const now=performance.now();
  if(now-lightT>500){lightT=now;pctx.drawImage(video,0,0,32,24);const d=pctx.getImageData(0,0,32,24).data;let s=0,s2=0,n=d.length/4;
    for(let i=0;i<d.length;i+=4){const y=0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];s+=y;s2+=y*y;}
    const mean=s/n,sd=Math.sqrt(Math.max(1,s2/n-mean*mean));lightB=Math.min(2.2,Math.max(0.7,118/Math.max(20,mean)));lightC=Math.min(1.8,Math.max(1,52/sd));
    $('lightInfo')&&($('lightInfo').textContent=`light ${mean.toFixed(0)} → ×${lightB.toFixed(2)} / contrast ×${lightC.toFixed(2)}`);}
  if(nc.width!==video.videoWidth){nc.width=video.videoWidth;nc.height=video.videoHeight;}
  nctx.filter=`brightness(${lightB}) contrast(${lightC})`;nctx.drawImage(video,0,0);return nc;}
// A hand must pass the sanity check on N consecutive frames before any mode acts on it (N=3, 2 below 12 fps).
let goodRun=0,rejectWhy='';
/** One frame of the gesture pipeline. Also driven by window.GestureOS.feed() for tests. */
function processHands(hands,scores=[]){
    const keep=[];for(let i=0;i<hands.length;i++){const q=plausibleHand(hands[i],scores[i]??1);if(q.ok)keep.push(hands[i]);else rejectWhy=q.why;}
    const needN=fpsNow<12?2:3;goodRun=keep.length?goodRun+1:0;
    $('handCheck')&&($('handCheck').textContent=keep.length?(goodRun>=needN?'hand ok':'checking '+goodRun+'/'+needN):hands.length?'ignored: '+rejectWhy:'—');
    hands=goodRun>=needN?keep:[];
    octx.clearRect(0,0,ov.width,ov.height);$('hands').textContent=hands.length;
    let g='none',conf=0,lm=null;pinchEv=[];
    if(hands.length){hands.forEach(drawHand);lm=hands[0];const now=performance.now(),m=mapInner(lm[8].x,lm[8].y);curPos=cursorF.update(m.x,m.y,now);
      pinch.track(curPos,now);pinchEv=pinch.update(pinchRatio(lm),now);
      if(pinchEv.some(e=>e.type==='down')){frozenPos=pinch.downPos||curPos;freezeUntil=now+FREEZE_MS;}
      if(now<freezeUntil&&frozenPos)curPos=frozenPos;
      const r=classify(lm,pinch.closed,prevRaw);prevRaw=r.name;g=r.name;conf=r.conf;
      const vec=features(lm);
      if(Object.keys(knn.classes()).length){const p=knn.predict(vec,+$('kVal').value||5);
        if(p){$('knnPred').textContent=p.label;$('knnConf').textContent='('+(p.conf*100).toFixed(0)+'%)';
          if($('useCustom').checked&&p.conf>.8&&p.dist<1.2){g=p.label;conf=p.conf;}}}
      if(recording)record(vec);if(calib)calibRecord(lm);}
    if(!hands.length){pinchEv=pinch.update(null);cursorF.reset();curPos=null;}
    updatePinchMeter(pinch.ratio,pinch.closed);
    $('raw').textContent=g;$('fstate').textContent=lm?fingerDebug(lm):'—';const sm=smoother.push(g);$('conf').textContent=(conf*sm.ratio*100).toFixed(0)+'%';
    $('gestureBadge').textContent=NAME(sm.label);
    if(sm.label!==prevG){if(sm.label!=='none')log('Gesture: '+sm.label);prevG=sm.label;}
    updateHud(sm.label);
    handleMode(sm.label,lm);
    return sm.label;
}
// ---------- Air Mouse: the fingertip drives a page cursor; a pinch clicks the element under it.
const pad=$('pad'),vc=$('vcursor'),pc=$('pageCursor');let clicks=0;
pad.querySelectorAll('.target').forEach(t=>t.addEventListener('click',()=>{clicks++;$('clickCount').textContent=clicks;t.classList.add('hit');pressFx(t);setTimeout(()=>t.classList.remove('hit'),300);lastAct('clicked '+t.textContent+' (#'+clicks+')');log('Click on '+t.textContent);}));
const toPage=q=>({x:q.x*innerWidth,y:q.y*innerHeight});
function airMouse(g,lm){if(!lm||!curPos){pc.classList.add('hidden');return;}
  const p=toPage(curPos);pc.classList.remove('hidden');pc.style.left=p.x+'px';pc.style.top=p.y+'px';pc.classList.toggle('down',pinch.closed);
  const r=pad.getBoundingClientRect();vc.style.left=(p.x-r.left)+'px';vc.style.top=(p.y-r.top)+'px';
  const under=document.elementFromPoint(p.x,p.y);pad.querySelectorAll('.target').forEach(t=>t.classList.toggle('hover',t===under));
  for(const e of pinchEv)if(e.type==='click'){const q=toPage(e.pos||curPos),el=document.elementFromPoint(q.x,q.y);clickRing();ripple(q.x,q.y);if(!el||!el.closest||!el.closest('.target'))lastAct('click (nothing there)');
    if(el&&el!==document.body){el.click();if(el.matches('input,textarea'))el.focus();log('Air click → '+(el.id?'#'+el.id:el.tagName.toLowerCase()+(el.textContent?` "${el.textContent.trim().slice(0,16)}"`:'')));}}}
// ---------- Air buttons (Draw / Slides): hover + pinch presses any .airbtn on the stage
const lastAct=t=>{$('lastAct').textContent=t;};
function ripple(x,y){const el=document.createElement('div');el.className='ripple';el.style.left=x+'px';el.style.top=y+'px';document.body.append(el);setTimeout(()=>el.remove(),600);}
function pressFx(el){el.classList.add('pressed');setTimeout(()=>el.classList.remove('pressed'),260);}
function airButtons(lm){if(!lm||!curPos){pc.classList.add('hidden');document.querySelectorAll('.airbtn.hover').forEach(b=>b.classList.remove('hover'));return null;}
  const p=toPage(curPos);pc.classList.remove('hidden');pc.style.left=p.x+'px';pc.style.top=p.y+'px';pc.classList.toggle('down',pinch.closed);
  const el=document.elementFromPoint(p.x,p.y),btn=el&&el.closest?el.closest('.airbtn'):null;
  document.querySelectorAll('.airbtn').forEach(b=>b.classList.toggle('hover',b===btn));
  for(const e of pinchEv)if(e.type==='click'){const q=toPage(e.pos||curPos),t=document.elementFromPoint(q.x,q.y),b=t&&t.closest?t.closest('.airbtn'):null;
    ripple(q.x,q.y);if(b){pressFx(b);b.click();lastAct('pressed '+(b.dataset.name||b.textContent.trim()));log('Air press → '+(b.dataset.name||b.textContent.trim()));}}
  return btn;}
// ---------- Air Draw
const dc=$('drawCanvas'),dctx=dc.getContext('2d');let last=null,fistT=0;const dEma=new EMA(.5);
dctx.lineCap='round';
let mid=null,penDown=false,penT=0;const CLEAR_MS=1200,PEN_GRACE=250;
/** Pen: index extended relative to its own MCP (any hand orientation), with hysteresis.
 *  Brief misclassifications keep the pen down for PEN_GRACE ms; only a clear fist / open palm / thumbs up or hand loss lifts it. */
let drawArmed=false,vT=0,lostT=0;const ARM_MS=800;
function setArmed(on,why){drawArmed=on;const b=$('armDraw');if(b){b.textContent=on?'■ Pause drawing':'▶ Start drawing';b.classList.toggle('on',on);}
  $('drawArm')&&($('drawArm').textContent=on?'ARMED':'PAUSED');$('drawArm')&&$('drawArm').classList.toggle('on',on);last=null;mid=null;penDown=false;if(why){lastAct('drawing '+(on?'armed':'paused')+' ('+why+')');log('Air Draw '+(on?'armed':'paused')+' · '+why);}}
/** Hold a V (peace) for 0.8 s to toggle drawing on/off. */
function vToggle(raw){const el=$('vHold');if(raw!=='peace'){vT=0;el&&el.style.setProperty('--p',0);return false;}
  const now=performance.now();if(!vT)vT=now;if(vT===Infinity)return true;const f=Math.min(1,(now-vT)/ARM_MS);el&&el.style.setProperty('--p',f);
  if(f>=1){vT=Infinity;setArmed(!drawArmed,'V held');}return true;}
const penGrace=()=>Math.max(PEN_GRACE,2.5*1000/Math.max(1,fpsNow)); // at 5 fps one dropped frame is 200 ms
function penState(g,lm){const now=performance.now();
  const raw=prevRaw; // raw (unsmoothed) label so a closing hand lifts the pen at once
  if(raw==='fist'||raw==='open_palm'||raw==='thumbs_up'){penDown=false;return false;}
  if(pinch.closed||indexPen(lm,penDown)){penDown=true;penT=now;return true;}
  if(penDown&&now-penT<penGrace())return true;penDown=false;return false;}
function airDraw(g,lm){const overBtn=airButtons(lm),now=performance.now();
  if(!lm){if(!lostT)lostT=now;if(now-lostT>penGrace()+150){last=null;mid=null;penDown=false;}holdClear(false);vToggle(null);return;} // short dropouts keep the stroke
  lostT=0;dEma.a=fpsNow<12?0.75:0.5; // less lag when points are sparse
  const p=dEma.update((1-lm[8].x)*dc.width,lm[8].y*dc.height);
  const toggling=vToggle(prevRaw);
  const down=drawArmed&&!toggling&&penState(g,lm);$('penState').textContent=!drawArmed?'paused':down?'PEN DOWN':'pen up';
  if(down&&!overBtn){
    if(last&&Math.hypot(p.x-last.x,p.y-last.y)>dc.width*0.35){last=null;mid=null;} // a jump this big is a re-detection, not a stroke
    if(last){dctx.strokeStyle=$('penColor').value;dctx.lineWidth=+$('penSize').value;dctx.lineJoin='round';
      // smooth: quadratic through midpoints, so slow cameras still give a continuous curve
      const m={x:(last.x+p.x)/2,y:(last.y+p.y)/2};dctx.beginPath();dctx.moveTo((mid||last).x,(mid||last).y);dctx.quadraticCurveTo(last.x,last.y,m.x,m.y);dctx.stroke();mid=m;}
    last={...p};}
  else{last=null;mid=null;} // closed hand / fist / palm = pen up, nothing else
  holdClear(g==='thumbs_up');}
function holdClear(on){const el=$('drawHold');if(!on){fistT=0;el.classList.remove('on');el.style.setProperty('--p',0);return;}
  if(!fistT)fistT=performance.now();const f=Math.min(1,(performance.now()-fistT)/CLEAR_MS);el.style.setProperty('--p',f);el.classList.add('on');
  if(f>=1&&fistT!==Infinity){clearDraw();lastAct('cleared (thumbs up)');fistT=Infinity;}}
$('armDraw').onclick=()=>setArmed(!drawArmed,'button');
const clearDraw=()=>{dctx.clearRect(0,0,dc.width,dc.height);log('Canvas cleared');};$('clearDraw').onclick=clearDraw;
$('saveDraw').onclick=()=>{const a=document.createElement('a');a.download='airdraw.png';a.href=dc.toDataURL();a.click();};
// ---------- Slides: point-and-hold at an edge, or a quick open-palm swipe
const SLIDES=[
 ['GestureOS','Control a computer with your hand and your voice, using only a webcam and a microphone.','#161714','#E4E2D4'],
 ['Seven modes','Air Mouse · Air Draw · Slides · Signs · OS Control · Voice · Train. Pick one from the tabs or say its name.','#E4E2D4','#0C0D0B'],
 ['Air Mouse & Slides','Point to move the ring. Pinch thumb and index to click: the click fires the moment the fingers touch, and the cursor holds still for a moment so you hit what you aimed at.','#1C1D19','#C4A035'],
 ['Air Draw','Press START or hold a V sign for 0.8 s to arm drawing. Index finger out draws, a fist lifts the pen, a thumbs up held 1.2 s clears.','#C4A035','#0C0D0B'],
 ['Signs','Static ASL letters (A B D I L O V W Y; an open spread palm is the rest pose) from finger curl, spread and thumb position. Calibrate any letter in the Train tab to fit your hand.','#0C0D0B','#E4E2D4'],
 ['How it works','MediaPipe Hands finds 21 points per hand. A One Euro filter steadies the cursor. A rule-based classifier reads finger curl, and k-NN learns your own gestures.','#E4E2D4','#0C0D0B'],
 ['Voice','Offline speech with Vosk in the Python bridge. Only exact command words count, so other speech, including Hindi, is ignored rather than guessed.','#1C1D19','#C4A035'],
 ['Semi-offline and private','The model, the page and the speech engine all run on this laptop. No video or audio leaves it. After the first load downloads MediaPipe (~8 MB), it works without internet.','#161714','#E4E2D4'],
 ['Slow cameras','Below 12 fps it switches to a low-FPS profile: stronger smoothing, longer grace periods and joined strokes, so a 5–10 fps webcam stays usable.','#C4A035','#0C0D0B'],
 ['Thank you','Deepanshu · 2026','#0C0D0B','#E4E2D4']];
let si=0,hist=[],cool=0;
function showSlide(){const [t,b,bg,fg]=SLIDES[si],el=$('slide');el.innerHTML='';const h=document.createElement('h3');h.textContent=t;const p=document.createElement('p');p.textContent=b;el.append(h,p);
  $('slideNo').textContent=(si+1)+' / '+SLIDES.length;el.style.background=bg;el.style.color=fg;}showSlide();
const flash=dir=>{const el=$(dir>0?'arrowNext':'arrowPrev');el.classList.add('fire');setTimeout(()=>el.classList.remove('fire'),350);};
const goSlide=k=>{si=(si+k+SLIDES.length)%SLIDES.length;showSlide();flash(k);log('Slide '+(si+1)+'/'+SLIDES.length);};
$('slidePrev').onclick=()=>goSlide(-1);$('arrowPrev').onclick=()=>goSlide(-1);$('arrowNext').onclick=()=>goSlide(1);$('slideNext').onclick=()=>goSlide(1);let edgeT=0,edgeDir=0;
const HOLD_MS=600,SWIPE_MS=300,SWIPE_DX=0.22,COOL_MS=900;
function holdUI(dir,f){for(const [id,d] of [['arrowPrev',-1],['arrowNext',1]]){const el=$(id);el.style.setProperty('--p',d===dir?f:0);el.classList.toggle('arming',d===dir&&f>0);}}
function slides(g,lm){const now=performance.now();airButtons(lm);
  // 1) point and hold at the left / right edge of the camera frame
  if(lm&&g==='point'){const x=1-lm[8].x,dir=x<0.25?-1:x>0.75?1:0;
    if(dir&&dir===edgeDir){const f=Math.min(1,(now-edgeT)/HOLD_MS);holdUI(dir,now>cool?f:0);if(f>=1&&now>cool){goSlide(dir);cool=now+COOL_MS;edgeT=now;}}
    else{edgeDir=dir;edgeT=now;holdUI(0,0);}}else{edgeDir=0;holdUI(0,0);}
  // 2) open-palm swipe: wrist x velocity over ~300 ms
  if(lm&&g==='open_palm'){hist.push({x:1-lm[0].x,t:now});hist=hist.filter(h=>now-h.t<=SWIPE_MS);
    if(hist.length>=3&&now>cool){const dx=hist.at(-1).x-hist[0].x;$('swipeMeter').style.setProperty('--p',Math.min(1,Math.abs(dx)/SWIPE_DX));$('swipeMeter').dataset.dir=dx>0?'→':'←';
      if(Math.abs(dx)>SWIPE_DX){log('Swipe '+(dx>0?'→':'←'));goSlide(dx>0?1:-1);hist=[];cool=now+COOL_MS;}}}
  else{hist=[];$('swipeMeter').style.setProperty('--p',0);}}
// ---------- Sign: hold a letter steady ~0.8 s to type it
let sCand=null,sT=0;
const sVotes=[],SIGN_VOTE_MS=600;
/** Per-user calibration (Train tab) wins when it is confident; otherwise the tolerant template scores. */
function readSign(lm){const r=signInfo(lm);if(r.rest)return r;if(Object.keys(signKnn.classes()).length){const p=signKnn.predict(signFeatures(lm),5);
    if(p&&p.conf>=0.6&&p.dist<2.5)return {letter:p.label,closest:p.label,conf:Math.max(p.conf,r.closest===p.label?r.conf:0),second:r.closest===p.label?r.second:r.closest,conf2:r.closest===p.label?r.conf2:r.conf,calib:true};}
  return r;}
function sign(lm){const now=performance.now();const r=lm?readSign(lm):{letter:null,closest:null,conf:0};
  sVotes.push({l:r.letter,t:now});while(sVotes.length&&now-sVotes[0].t>SIGN_VOTE_MS)sVotes.shift();
  const c={};for(const v of sVotes)c[v.l]=(c[v.l]||0)+1;let L=null,bc=0;for(const k in c)if(c[k]>bc){bc=c[k];L=k;}
  if(L==='null'||bc/sVotes.length<0.55)L=null;
  const nm=x=>x===' '?'space':x;
  if(r.rest){sVotes.length=0;}
  $('signLetter').textContent=r.rest?'Rest':L===' '?'␣':(L||'?');$('signClosest').textContent=r.closest?nm(r.closest):'—';$('signConf').textContent=r.rest?'resting — make a letter':lm?(r.conf*100).toFixed(0)+'%'+(r.calib?' · calibrated':''):'—';
  $('signTop2').textContent=lm&&r.closest?`1. ${nm(r.closest)} ${(r.conf*100).toFixed(0)}%   2. ${nm(r.second)} ${(r.conf2*100).toFixed(0)}%`:'—';
  document.querySelectorAll('#signCard li').forEach(li=>{const p=li.dataset.l===r.closest?r.conf:li.dataset.l===r.second?r.conf2:0;li.classList.toggle('on',li.dataset.l===(L||''));li.style.setProperty('--m',p.toFixed(2));li.dataset.pct=lm&&p?(p*100).toFixed(0)+'%':'';});
  if(L!==sCand){sCand=L;sT=performance.now();$('signHold').style.setProperty('--p',0);return;}
  if(L){const f=Math.min(1,(performance.now()-sT)/800);$('signHold').style.setProperty('--p',f);
    if(f>=1){const t=$('signText');if(!(L===' '&&t.textContent.endsWith(' ')))t.textContent+=L;sT=performance.now()+400;log('Typed "'+L+'"');}}}
$('signClear').onclick=()=>$('signText').textContent='';$('signSpace').onclick=()=>{const t=$('signText');if(!t.textContent.endsWith(' '))t.textContent+=' ';lastAct('space');};
// ---------- Training
let recording=false,recName='',recN=0;
function record(vec){knn.add(recName,vec);recN++;$('trainStatus').textContent=`Recording "${recName}": ${recN}/60`;
  if(recN>=60){recording=false;knn.save();renderClasses();$('trainStatus').textContent=`Saved 60 samples for "${recName}".`;log('Trained '+recName);}}
let calib=null,calibN=0;const CALIB_N=40;
function calibRecord(lm){signKnn.add(calib,signFeatures(lm));calibN++;$('calibStatus').textContent=`Calibrating "${calib===' '?'space':calib}": ${calibN}/${CALIB_N}`;
  if(calibN>=CALIB_N){signKnn.save();log('Calibrated sign '+calib);calib=null;renderCalib();}}
function renderCalib(){const c=signKnn.classes();$('calibStatus').textContent=Object.keys(c).length?'Calibrated: '+Object.entries(c).map(([l,n])=>`${l===' '?'space':l} (${n})`).join(', '):'No letters calibrated — built-in templates are used.';}
$('calibBtn').onclick=()=>{if(!running)return alert('Start the camera first');const L=$('calibLetter').value;signKnn.removeClass(L);calibN=0;
  $('calibStatus').textContent='Hold the letter… capturing in 1.5 s';setTimeout(()=>calib=L,1500);};
$('calibReset').onclick=()=>{signKnn.reset();renderCalib();};renderCalib();
$('recBtn').onclick=()=>{const n=$('gName').value.trim();if(!n)return alert('Enter a gesture name');if(!running)return alert('Start the camera first');
  recName=n;recN=0;$('trainStatus').textContent='Get ready… recording in 2s';setTimeout(()=>recording=true,2000);};
function renderClasses(){const ul=$('classList');ul.innerHTML='';for(const [l,c] of Object.entries(knn.classes())){const li=document.createElement('li');const nb=document.createElement('b');nb.textContent=l;li.append(nb,` — ${c} samples `);
  const b=document.createElement('button');b.textContent='✕';b.onclick=()=>{knn.removeClass(l);renderClasses();};li.append(b);ul.append(li);}$('takes').textContent=Object.keys(knn.classes()).length;}
renderClasses();
$('resetBtn').onclick=()=>{if(confirm('Delete all custom gestures?')){knn.reset();renderClasses();}};
$('exportBtn').onclick=()=>{const a=document.createElement('a');a.download='gestureos-model.json';a.href=URL.createObjectURL(new Blob([knn.export()]));a.click();};
$('importFile').onchange=async e=>{try{knn.import(await e.target.files[0].text());renderClasses();log('Model imported');}catch(err){alert(err.message);}};
function handleMode(g,lm){if(mode==='cursor')airMouse(g,lm);else if(mode==='draw')airDraw(g,lm);else if(mode==='slides')slides(g,lm);else if(mode==='sign')sign(lm);else if(mode==='os')osControl(g,lm);
  if(mode==='cursor'&&osToggle.checked)osControl(g,lm);
  if(mouseIsDown&&!OS_MODES.has(mode))releaseMouse(true);}

// ---------- HUD, legend, pinch meter, click ring
const LEGEND={cursor:[['☝️','Point','move cursor'],['🤏','Pinch','click (hold = press)']],
 draw:[['✌️','V held 0.8 s / START','arm or pause drawing'],['☝️','Point','draw (when armed)'],['✊','Fist','lift pen'],['👍','Thumbs up 1.2 s','clear']],
 slides:[['☝️','Point + hold at edge','next / back'],['🖐','Palm swipe','next / back']],
 sign:[['🤟','Letter','hold 0.8 s to type'],['🖐','Open palm, spread','rest (types nothing)'],['🤏','Pinch SPACE','space']],
 train:[['●','Record','60 samples per class'],['🧠','k-NN','live prediction']],
 voice:[['🎙','Say exactly','next · back · draw · mouse · slides · clear · stop'],['∅','Other speech','ignored']],
 os:[['☝️','Point','move OS cursor'],['🤏','Pinch','click (200 ms lookback)'],['🤏⏱','Pinch > 450 ms','drag'],['✌️↕','Peace up/down','scroll'],['✊','Fist 1 s / Esc','pause'],['🖐','Palm 2 s','pause / re-enable']]};
const MODE_NAME={voice:'Voice',cursor:'Air Mouse',draw:'Air Draw',slides:'Slides',sign:'Sign Letters',train:'Train',os:'OS Control'};
let legendMode=null;
const GKEY=n=>{n=n.toLowerCase();return /pinch/.test(n)?'pinch':/point/.test(n)?'point':/palm|swipe/.test(n)?'open_palm':/fist/.test(n)?'fist':/thumbs/.test(n)?'thumbs_up':/peace/.test(n)?'peace':'';};
function updateHud(g){$('hudMode').textContent=MODE_NAME[mode];$('hudGesture').textContent=NAME(g).toLowerCase();$('hudFps').textContent=String(Math.min(999,+$('fps').textContent||0)).padStart(3,'0');
  if(legendMode!==mode){legendMode=mode;$('legend').innerHTML=LEGEND[mode].map(([i,n,a],k)=>`<div data-g="${GKEY(n)}"><i>${String(k+1).padStart(2,'0')}</i>${n}<em>→ ${a}</em></div>`).join('');}
  $('legend').querySelectorAll('div').forEach(d=>d.classList.toggle('on',!!d.dataset.g&&d.dataset.g===g));}
const PMAX=0.8;
(()=>{const m=$('pinchMeter');for(const [v,c] of [[pinch.close,'close'],[pinch.open,'open']]){const l=document.createElement('i');l.className='thr '+c;l.style.left=v/PMAX*100+'%';l.title=c+' '+v;m.append(l);}})();
function updatePinchMeter(r,closed){$('pinchFill').style.width=(r==null?0:Math.min(1,r/PMAX)*100)+'%';$('pinchMeter').classList.toggle('closed',closed);$('pinchVal').textContent=r==null?'—':r.toFixed(2);}
function clickRing(){if(!curPos)return;const w=document.querySelector('.camwrap'),el=document.createElement('div');el.className='ring';
  el.style.left=(curPos.x*70+15)+'%';el.style.top=(curPos.y*70+15)+'%';w.append(el);setTimeout(()=>el.remove(),450);}
document.querySelectorAll('#tabs button').forEach(b=>b.addEventListener('click',()=>updateHud(prevG)));updateHud('none');
// ---------- OS Control (bridge v1.1: server starts paused; toggle = resume, any pause = kill)
const bridge=new BridgeClient();
const killBtn=$('killBtn'),osToggle=$('osEnable');
let bridgeState='disconnected',pauseReason='';
const OS_MODES=new Set(['cursor','os']);
const controlling=()=>bridge.ready&&!bridge.killed&&osToggle.checked&&OS_MODES.has(mode);
function renderChip(){const c=$('bridgeChip');let cls='off',t='NO BRIDGE';
  if(bridgeState==='connecting'){cls='connecting';t='CONNECTING…';}
  else if(bridge.ready){if(controlling()){cls='live';t='CONNECTED · LIVE';}else if(osToggle.checked){cls='connecting';t='RESUMING…';}else{cls='paused';t='CONNECTED · PAUSED'+(pauseReason?' ('+pauseReason+')':'');}}
  $('bridgeState').textContent=t;
  c.className='chip '+cls;c.textContent=t;const armed=controlling();document.body.classList.toggle('armed',armed);
  $('armCap').textContent=armed?'live · real mouse':(bridge.ready?'linked · paused':'off');
  $('hudBackend').textContent=bridge.ready?bridge.backend:'—';}
bridge.addListener('log',log);
bridge.addListener('rtt',r=>$('ping').textContent=r.toFixed(1)+' ms');
bridge.addListener('ack',m=>{pauseReason=m.killed?'start':'';
  if(osToggle.checked){bridge.resume();log('OS control enabled → resume');}else if(!m.killed){bridge.kill();}renderChip();});
bridge.addListener('state',({killed,reason})=>{
  if(killed){releaseMouse(false);pauseReason=reason;if(osToggle.checked){osToggle.checked=false;log(`OS control paused by bridge (${reason}). Re-enable to continue.`);}else log(`Bridge paused (${reason})`);}
  else{pauseReason='';log('Bridge resumed');}renderChip();});
bridge.addListener('status',st=>{bridgeState=st;
  if(st==='disconnected'||st==='error'){if(osToggle.checked)log('No bridge at '+$('bridgeUrl').value+' — run: python -m bridge');$('ping').textContent='—';releaseMouse(false);if(osToggle.checked){osToggle.checked=false;}}renderChip();});
osToggle.onchange=()=>{if(osToggle.checked){if(bridge.ready){bridge.resume();log('OS control enabled');}else{log('Lever on → connecting to bridge…');bridge.connect($('bridgeUrl').value.trim());}}else pauseOS('toggle');renderChip();};
$('bridgeConnect').onclick=()=>bridge.connect($('bridgeUrl').value.trim());
$('bridgeDisconnect').onclick=()=>{pauseOS(null);bridge.disconnect();};
killBtn.onclick=()=>pauseOS('KILL button');
// Open palm 2 s toggles control: pause if live, re-enable if paused.
function toggleKill(){if(osToggle.checked||mouseIsDown)pauseOS('palm 2 s');}
window.addEventListener('keydown',e=>{if(e.key==='Escape'||e.key==='F9'){e.preventDefault();pauseOS(e.key);}},true);
window.addEventListener('blur',()=>pauseOS('window blur'));
document.addEventListener('visibilitychange',()=>{if(document.hidden)pauseOS('tab hidden');});
window.addEventListener('beforeunload',()=>{releaseMouse(true);bridge.disconnect(true);});
let mouseIsDown=false,scrollY=null,scrollAcc=0,palmStart=0,palmFired=false,fistStart=0;
const osAct=a=>$('osAction').textContent=a;
function releaseMouse(send){if(mouseIsDown){if(send&&bridge.ready)bridge.raw({type:'mouseUp',button:'left'});mouseIsDown=false;osAct('released');}}
/** Release any held button, send kill (bridge pauses + releases), toggle off. reason=null → silent. */
function pauseOS(reason){releaseMouse(true);const was=osToggle.checked;osToggle.checked=false;
  if(bridge.connected)bridge.kill();pinch.reset();scrollY=null;if(reason){pauseReason=reason;if(was)log('OS control paused ('+reason+')');}osAct('paused');renderChip();}
function osControl(g,lm){
  const now=performance.now();
  // Open palm held 2 s → bridge kill/resume (works while paused or killed).
  if(g==='open_palm'){if(!palmStart){palmStart=now;palmFired=false;}const f=Math.min(1,(now-palmStart)/2000);$('palmProg').style.width=f*100+'%';
    if(f>=1&&!palmFired){palmFired=true;toggleKill();}}else{palmStart=0;$('palmProg').style.width='0';}
  // Fist held 1 s → pause.
  if(g==='fist'){releaseMouse(true);if(!fistStart)fistStart=now;else if(now-fistStart>1000&&(osToggle.checked||bridge.ready&&!bridge.killed))pauseOS('fist 1 s');}else fistStart=0;
  // Lost hand → release + pause.
  if(!lm){if(osToggle.checked||mouseIsDown)pauseOS('hand lost');scrollY=null;return;}
  const live=controlling();
  for(const e of pinchEv){
    if(e.type==='down'){const q=e.pos||curPos;clickRing();if(live&&g!=='fist'){bridge.move(q.x,q.y,true);bridge.mouseDown();mouseIsDown=true;osAct('press');}}
    else if(e.type==='drag'){osAct('drag');}
    else if(e.type==='up'){if(mouseIsDown){bridge.mouseUp();mouseIsDown=false;osAct(e.click?'click':'drop');if(e.click)log('OS click');}}
  }
  // Cursor: point moves; during a pinch only after drag threshold (short pinch = click at lookback position).
  if(live&&curPos&&(g==='point'||(pinch.closed&&pinch.dragging))){bridge.move(curPos.x,curPos.y);if(g==='point')osAct('move');}
  // Peace: vertical motion scrolls.
  if(g==='peace'){const y=(lm[8].y+lm[12].y)/2;if(scrollY!==null){scrollAcc+=(y-scrollY)*60;const n=Math.trunc(scrollAcc);
      if(n!==0){if(live)bridge.scroll(n);scrollAcc-=n;osAct('scroll '+(n>0?'↓':'↑'));}}scrollY=y;}
  else{scrollY=null;scrollAcc=0;}
}
renderChip();
// ---------- Voice (Web Speech API; works in Chrome and Edge only — it streams audio to the browser vendor's speech service)
const SR=window.SpeechRecognition||window.webkitSpeechRecognition;let rec=null,wantListen=false,restarts=0;
const UA=navigator.userAgent,BROWSER=/OPR\/|Opera/.test(UA)?'Opera':navigator.brave?'Brave':/Edg\//.test(UA)?'Edge':/Firefox\//.test(UA)?'Firefox':/Chrome\//.test(UA)?'Chrome':/Safari\//.test(UA)?'Safari':'this browser';
const VOICE_OK=!!SR&&(BROWSER==='Chrome'||BROWSER==='Edge'||BROWSER==='Safari');
const vStatus=(s,cls='')=>{const el=$('voiceStatus');el.textContent=s;el.dataset.s=cls;};
const SYN={next:['next','forward','ahead','right','skip','nest','neck','text','necks'],back:['back','previous','prev','before','left','go back','backward','bag','black'],
 clear:['clear','erase','wipe','reset','clean','delete','claire','clean up'],stop:['stop','pause','kill','halt','freeze','stopped','top','emergency'],
 draw:['draw','drawing','paint','pen','air draw','drew','drawer','raw'],mouse:['mouse','cursor','pointer','air mouse','mice','mouth'],slides:['slides','slide','presentation','slideshow','deck','light'],
 sign:['sign','signs','letters','sine','sight','spell'],train:['train','training','trainer','teach','rain']};
const ACT={next:()=>{goSlide(1);return 'next slide';},back:()=>{goSlide(-1);return 'previous slide';},clear:()=>{clearDraw();return 'clear canvas';},stop:()=>{pauseOS('voice');return 'pause OS control';},
 draw:()=>{tab('draw');return 'Air Draw';},mouse:()=>{tab('cursor');return 'Air Mouse';},slides:()=>{tab('slides');return 'Slides';},sign:()=>{tab('sign');return 'Sign';},train:()=>{tab('train');return 'Train';}};
const lev=(a,b)=>{const m=[...Array(b.length+1).keys()];for(let i=1;i<=a.length;i++){let p=m[0];m[0]=i;for(let j=1;j<=b.length;j++){const t=m[j];m[j]=Math.min(m[j]+1,m[j-1]+1,p+(a[i-1]===b[j-1]?0:1));p=t;}}return m[b.length];};
/** Forgiving match: phrase synonyms, then whole words, then one-typo fuzzy match on words of 4+ letters. Stop wins ties (safety). */
export function matchVoice(text){const t=' '+text.toLowerCase().replace(/[^a-z ]/g,' ').replace(/\s+/g,' ').trim()+' ',words=t.trim().split(' ');
  if(words.length>4||!t.trim())return null; // a command is a short phrase; longer speech (e.g. Hindi/Hinglish) is ignored
  const order=['stop','next','back','clear','draw','mouse','slides','sign','train'];
  for(const k of order)for(const s of SYN[k])if(t.includes(' '+s+' '))return k;
  for(const k of order)for(const s of SYN[k])if(!s.includes(' ')&&s.length>=4&&words.some(w=>w.length>=4&&lev(w,s)<=1))return k;
  return null;}
function voiceCommand(text,engine=''){$('voiceText').textContent='“'+text+'”';const k=matchVoice(text);
  if(k){const r=ACT[k]();$('voiceCmd').textContent=r;vStatus(`heard${engine}: “${text}” → ${r}`,'ok');log('Voice: '+r);return r;}
  $('voiceCmd').textContent='ignored';vStatus(`ignored${engine}: “${text}” — not a command`,'warn');return null;}
const ERR={'not-allowed':'microphone blocked for this site — click the lock/mic icon in the address bar → Allow, then Start again','service-not-allowed':'this browser has no speech service — switching to Offline',
 'network':'the online speech service could not be reached — switching to Offline','no-speech':'no speech heard yet','audio-capture':'no microphone found / mic busy in another app','aborted':'aborted'};
let engine=null,micStream=null,audioCtx=null,meterRaf=0,gotResult=false,browserTimer=0;
function setBtn(on){$('voiceBtn').textContent=on?'■ Stop listening':'● Start listening';$('voiceBtn').classList.toggle('on',on);}
function setLevel(v,src){$('micMeter').style.setProperty('--p',Math.min(1,v).toFixed(3));$('micSrc').textContent=src;}
function voiceEngineName(){return engine==='offline'?'Offline (Vosk in bridge)':engine==='browser'?`Browser (${BROWSER})`:'—';}
function showEngine(){$('voiceEngineNow').textContent=voiceEngineName();}
/** Browser mic meter from the getUserMedia stream: proves audio reaches the page even if recognition fails. */
function startMeter(stream){try{audioCtx=new (window.AudioContext||window.webkitAudioContext)();const an=audioCtx.createAnalyser();an.fftSize=512;
  audioCtx.createMediaStreamSource(stream).connect(an);const buf=new Uint8Array(an.fftSize);
  const tick=()=>{an.getByteTimeDomainData(buf);let s=0;for(const v of buf){const x=(v-128)/128;s+=x*x;}if(engine!=='offline')setLevel(Math.sqrt(s/buf.length)*6,'browser mic');meterRaf=requestAnimationFrame(tick);};tick();}catch(e){log('Mic meter: '+e.message);}}
function stopMeter(){cancelAnimationFrame(meterRaf);try{audioCtx&&audioCtx.close();}catch{}audioCtx=null;if(micStream){micStream.getTracks().forEach(t=>t.stop());micStream=null;}setLevel(0,'—');}
// ---- Offline engine: the Python bridge records the default Windows mic and runs Vosk; no browser permission involved.
function startOffline(why=''){engine='offline';wantListen=true;setBtn(true);showEngine();
  vStatus((why?why+' · ':'')+'offline: connecting to the bridge…','on');
  const go=()=>bridge.raw({type:'voice_start'});
  if(bridge.connected)go();else{bridge.connect($('bridgeUrl').value.trim());const t0=performance.now();const w=setInterval(()=>{if(bridge.connected){clearInterval(w);go();}
    else if(performance.now()-t0>4000){clearInterval(w);vStatus('offline: no bridge at '+$('bridgeUrl').value+' — run  .venv\\Scripts\\python.exe -m bridge','err');wantListen=false;setBtn(false);}},150);}}
bridge.addListener('voice',m=>{if(engine!=='offline')return;if(!m.final){vStatus(`hearing (offline): “${m.text}”…`,'on');return;}
  if(m.ignored||!m.command){$('voiceText').textContent='“'+m.text+'”';$('voiceCmd').textContent='ignored';vStatus(`ignored (offline): “${m.text}” — ${m.ignored||'not a command'}${m.conf!=null?' · conf '+m.conf:''}`,'warn');return;}
  voiceCommand(m.text,' (offline)');});
bridge.addListener('voice_level',m=>{if(engine==='offline')setLevel(m.level,'bridge mic');});
bridge.addListener('voice_status',m=>{if(engine!=='offline')return;vStatus(m.state+': '+m.message,m.state==='error'?'err':m.state==='listening'?'on':'');
  if(m.state==='error'||m.state==='stopped'){if(m.state==='error')log('Voice offline: '+m.message);wantListen=false;setBtn(false);}});
// ---- Browser engine (Web Speech API): a NEW recognition object per session/restart.
function startBrowser(){engine='browser';wantListen=true;restarts=0;gotResult=false;setBtn(true);showEngine();launch();
  clearTimeout(browserTimer);browserTimer=setTimeout(()=>{if(engine==='browser'&&wantListen&&!gotResult&&$('voiceEngine').value==='auto'){stopBrowser();startOffline('browser recognition produced nothing in 10 s');}},10000);}
function stopBrowser(){wantListen=false;clearTimeout(browserTimer);try{rec&&rec.abort();}catch{}rec=null;}
function fallback(reason){if($('voiceEngine').value==='auto'){stopBrowser();startOffline(reason);}else{wantListen=false;setBtn(false);}}
function launch(){const r=new SR();rec=r;r.lang=$('voiceLang').value||'en-IN';r.continuous=true;r.interimResults=true;r.maxAlternatives=3;
  r.onstart=()=>vStatus(`listening (${BROWSER})… say “next”, “back”, “draw”…`,'on');
  r.onresult=e=>{gotResult=true;const x=e.results[e.results.length-1];const tx=x[0].transcript.trim();
    if(!x.isFinal){vStatus(`hearing: “${tx}”…`,'on');return;}
    restarts=0;for(let i=0;i<x.length;i++)if(matchVoice(x[i].transcript)){voiceCommand(x[i].transcript.trim());return;}voiceCommand(tx);};
  r.onerror=e=>{const m=ERR[e.error]||e.error;log('Voice error: '+e.error);
    if(e.error==='no-speech'){vStatus('no-speech: '+m,'warn');return;}
    vStatus('error: '+e.error+' — '+m,'err');
    if(e.error!=='aborted')fallback('browser speech failed ('+e.error+')');};
  r.onend=()=>{if(rec!==r||engine!=='browser')return;if(wantListen&&restarts<20){restarts++;setTimeout(()=>{if(wantListen&&engine==='browser')try{launch();}catch(err){fallback('restart failed: '+err.message);}},restarts>3?1500:250);}
    else{if(wantListen)fallback('browser recognition kept stopping');}};
  try{r.start();}catch(err){fallback('start failed: '+err.message);}}
function stopVoice(){if(engine==='offline')bridge.raw({type:'voice_stop'});stopBrowser();engine=null;showEngine();stopMeter();setBtn(false);vStatus('idle','');}
/** Click handler: getUserMedia is the FIRST call, synchronously inside the user gesture, so the browser always shows its permission prompt. */
$('voiceBtn').onclick=()=>{
  if(wantListen||engine){stopVoice();return;}
  const choice=$('voiceEngine').value; // auto | browser | offline
  if(choice==='offline'){startOffline();return;} // bridge records the mic itself; no browser prompt needed
  if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){vStatus('no getUserMedia here (needs HTTPS or localhost) — using Offline','warn');startOffline();return;}
  const p=navigator.mediaDevices.getUserMedia({audio:true});
  vStatus('asking for microphone permission… (look for the prompt by the address bar)','on');
  p.then(stream=>{micStream=stream;startMeter(stream);const tr=stream.getAudioTracks()[0];log('Mic: '+(tr?tr.label:'?'));$('micName').textContent=tr?tr.label:'—';
      if(!SR){choice==='browser'?vStatus(`${BROWSER} has no Web Speech API — pick Offline`,'err'):startOffline(`${BROWSER} has no Web Speech API`);return;}
      if(choice==='auto'&&!VOICE_OK){startOffline(`${BROWSER} has no working speech service`);return;}
      startBrowser();})
   .catch(e=>{const n=e.name==='NotAllowedError'?'permission denied (not-allowed) — click the lock icon → Microphone → Allow':e.name==='NotFoundError'?'no microphone found (audio-capture)':e.name+': '+e.message;
      vStatus('microphone: '+n,'err');log('Mic error: '+e.name);if(choice==='auto')startOffline('browser mic '+e.name);});};
$('voiceEngine').onchange=()=>{if(wantListen||engine){stopVoice();}};
showEngine();
vStatus(!SR?`${BROWSER}: no Web Speech API — Auto will use Offline (bridge)`:VOICE_OK?`ready (${BROWSER}) — press Start listening`:`${BROWSER} detected — Auto will use the Offline engine`,!SR||!VOICE_OK?'warn':'');
// ---------- Test hook: replay synthetic landmarks without a camera
window.GestureOS={get drawArmed(){return drawArmed;},armDraw:on=>setArmed(on,'test'),plausibleHand,get armed(){return controlling();},get lever(){return osToggle.checked;},feed:(hands)=>processHands(hands||[]),setMode:m=>tab(m),voice:voiceCommand,matchVoice,get voiceEngine(){return engine;},bridge,get mode(){return mode;},get clicks(){return clicks;},get slide(){return si;},get typed(){return $('signText').textContent;},calibrateSign:(L,lms)=>{for(const lm of lms)signKnn.add(L,signFeatures(lm));signKnn.save();renderCalib();},
  drawnPixels:()=>{const d=dctx.getImageData(0,0,dc.width,dc.height).data;let n=0;for(let i=3;i<d.length;i+=4)if(d[i])n++;return n;}};
// ---------- PWA
if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js').then(()=>log('Offline cache ready (service worker)')).catch(e=>console.warn('SW',e));
