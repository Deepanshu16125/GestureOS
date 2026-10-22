import test from 'node:test';import assert from 'node:assert/strict';
import {signInfo,isRest,plausibleHand,LETTERS} from '../js/gestures.js';
import {PinchFSM} from '../js/filters.js';
import {make,hand,POSES,LETTER_POSES} from './hands.mjs';
const thumbOnPinky=h=>{const o=[...h];o[4]={x:h[19].x+0.005,y:h[19].y,z:0};o[3]={x:(o[4].x+h[2].x)/2,y:(o[4].y+h[2].y)/2,z:0};return o;};
for(const pk of ['curl','half',[60,80,50]])for(const v of [{},{mirror:true},{rot:30},{rot:-40,scale:1.3}])
  test(`W with pinky ${JSON.stringify(pk)}, thumb on pinky ${JSON.stringify(v)}`,()=>{
    const r=signInfo(thumbOnPinky(hand({thumb:'in',fingers:['up','up','up',pk],spread:8,...v})));assert.equal(r.letter,'W',JSON.stringify(r));assert.ok(r.conf>=0.7);});
test('V is not read as W and W not as V/B',()=>{assert.equal(signInfo(make(LETTER_POSES.V)).letter,'V');assert.equal(signInfo(make(LETTER_POSES.W)).letter,'W');});
for(const v of [{},{mirror:true},{rot:25},{scale:0.7}])test(`open spread palm is rest ${JSON.stringify(v)}`,()=>{const h=make(POSES.open_palm,v);assert.ok(isRest(h));const r=signInfo(h);assert.equal(r.letter,null);assert.ok(r.rest);});
test('B (thumb folded, fingers together) is not rest',()=>{assert.equal(isRest(make(LETTER_POSES.B)),false);assert.equal(signInfo(make(LETTER_POSES.B)).letter,'B');});
test('no space letter in the set',()=>assert.ok(!(' ' in LETTERS)));
test('plausible: real poses pass',()=>{for(const p of Object.values(POSES))assert.ok(plausibleHand(make(p)).ok);for(const p of Object.values(LETTER_POSES))assert.ok(plausibleHand(make(p)).ok);});
test('plausible: low handedness score, tiny blob and scrambled points are rejected',()=>{
  assert.equal(plausibleHand(make(POSES.open_palm),0.5).ok,false);
  assert.equal(plausibleHand(make(POSES.open_palm,{scale:0.15})).ok,false);
  let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
  let rejected=0;for(let n=0;n<50;n++){const lm=Array.from({length:21},()=>({x:0.4+rnd()*0.2,y:0.4+rnd()*0.2,z:0}));if(!plausibleHand(lm).ok)rejected++;}
  assert.ok(rejected>=40,String(rejected));});
test('PinchFSM: click fires on the closing frame, once, with debounce',()=>{const f=new PinchFSM({close:0.38,open:0.52,debounceMs:250});
  f.track({x:.5,y:.5},0);let e=f.update(0.3,0);assert.ok(e.some(x=>x.type==='click'));
  assert.equal(f.update(0.3,30).filter(x=>x.type==='click').length,0);f.update(0.6,60);
  assert.equal(f.update(0.3,100).filter(x=>x.type==='click').length,0,'debounced');f.update(0.6,150);
  assert.equal(f.update(0.3,400).filter(x=>x.type==='click').length,1);
  assert.equal(f.update(0.45,420).length,0,'hysteresis holds');});
