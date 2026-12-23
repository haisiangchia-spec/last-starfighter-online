import {defaultWeaponTarget,targetDescription,canvasCoordinates,attachHexInspector} from './tactical-inspection.js?v=1';
import {runFirePlayback,createLiveLog,renderCombatLog,normalizeCombatLog,unlockCombatAudio,playCombatSound} from './combat-playback.js?v=2';
import {initializeApp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import {getAuth,onAuthStateChanged,signInAnonymously,connectAuthEmulator} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import {getFirestore,connectFirestoreEmulator,doc,getDoc,setDoc,updateDoc,writeBatch,onSnapshot,runTransaction,serverTimestamp} from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import {firebaseConfig} from './firebase-config.js';
const escapeHtml=value=>String(value).replace(/[&<>\"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[ch]));
const $=id=>document.getElementById(id),room=(new URLSearchParams(location.hash.slice(1))).get('room')?.toUpperCase();
const app=initializeApp(firebaseConfig),auth=getAuth(app),db=getFirestore(app);if(location.hostname==='127.0.0.1'&&new URLSearchParams(location.search).has('emulator')){connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});connectFirestoreEmulator(db,'127.0.0.1',8080)}
let rechargeQueued=false;let lastOrderError='';
let computerPilots=[],computerSubmissions=new Set();let uid,role,state,roomOwner=false,pilotNames={},unsubscribe,locked=false,previousState=null,animation=null,swarmPlans={},selectedSwarm='SW-01',mapZoom=1.45,inspectedSide=null,showTacticalArcs=true;
// Axial hex facings clockwise, matching the existing local game's directional convention.
const dirs=[[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
const moves=['hold','F','L','R'];const NQ=19,NR=13;
function parsePlan(plan){if(typeof plan!=='string'||!/^[FLR]{0,5}$/.test(plan))throw Error('Movement must contain 0–5 F/L/R steps.');return [...plan]}
function moveLimit(s){let n=Math.max(0,(s.type==='swarm'?3:5)-Math.max(Math.floor((s.engine||0)/2),Math.floor((s.hull||0)/4)));if((s.half||0)>=3)n=0;else if(s.half===2)n=n>=3?1:0;else if(s.half===1)n=Math.ceil(n/2);if(s.constant!==null&&s.constant!==undefined)n=Math.min(n,s.constant);return n}
function turnLimit(s){return Math.max(0,3-Math.max(Math.floor((s.engine||0)/4),Math.floor((s.hull||0)/8)))}
function predict(ship,plan){const s={...ship};const steps=parsePlan(plan);if(steps.length>moveLimit(s))throw Error('Engine damage limits movement to '+moveLimit(s)+' steps.');if(!s.stabilizer&&(s.pilot||0)<6&&!s.unconsciousPilot&&steps.filter(x=>x!=='F').length>turnLimit(s)&&!s.restrict?.startsWith('lock')&&(s.constant===null||s.constant===undefined))throw Error('System damage limits turns to '+turnLimit(s)+'.');if((s.pilot||0)>=6&&steps.length)throw Error('Pilot killed; movement is uncontrolled.');if(s.unconsciousPilot===1&&steps.length)throw Error('Pilot unconscious.');if(s.restrict==='noL'&&steps.includes('L')||s.restrict==='noR'&&steps.includes('R'))throw Error('Steering restriction prevents this turn.');if(s.restrict?.startsWith('lock')&&steps.some(x=>x!==({lockL:'L',lockR:'R',lockF:'F'}[s.restrict])))throw Error('Steering locked to '+s.restrict+'.');if(s.constant!==null&&s.constant!==undefined&&steps.length!==Math.min(s.constant,moveLimit(s)))throw Error('Constant-speed damage requires '+Math.min(s.constant,moveLimit(s))+' steps.');for(const cmd of steps){const [dq,dr]=dirs[s.d];s.q+=dq;s.r+=dr;if(cmd==='L')s.d=(s.d+5)%6;if(cmd==='R')s.d=(s.d+1)%6;if(s.q<0||s.q>=NQ||s.r<0||s.r>=NR)break}return s}
const facingNames=['E','SE','SW','W','NW','NE'];
function facingToTarget(a,b){
 const dq=b.q-a.q,dr=b.r-a.r;if(dq===0&&dr===0)return 0;
 let best=0,bestError=Infinity;
 for(let j=0;j<6;j++){
  const u=dirs[j],cross=Math.abs(u[0]*dr-u[1]*dq),dot=u[0]*dq+u[1]*dr;
  if(dot<=0)continue;
  const error=cross/Math.max(.001,dot);
  if(error<bestError){bestError=error;best=j}
 }
 return best;
}
function inArc(a,b){const t=facingToTarget(a,b);return ((t-a.d+6)%6)<=1||((a.d-t+6)%6)<=1}

// House-rule exception to FASA 1984 p.19: no manual placement.
// Every asteroid-enabled match has exactly two seven-hex counters and
// a seeded random number (10–20 inclusive) of single-hex counters.
// The seed determines both the count and layout for multiplayer replay.
const LARGE_ASTEROID_OFFSETS=[[0,0],...dirs];
function generateAsteroidField(seed=1984,occupied=[]){
 let rng=(Number(seed)>>>0)||1;
 const random=()=>{rng=(Math.imul(1664525,rng)+1013904223)>>>0;return rng/4294967296};
 const ships=occupied.map(p=>typeof p==='string'?{q:Number(p.split(',')[0]),r:Number(p.split(',')[1])}:p);
 const nearShip=(q,r)=>ships.some(p=>distance({q,r},p)<=1);
 const rocks=new Set(),counters=[];

 // A fixed candidate catalogue, shuffled using the selected match seed.
 const candidates=[];
 for(let q=6;q<=12;q++)for(let r=2;r<=10;r++)candidates.push({q,r});
 for(let i=candidates.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[candidates[i],candidates[j]]=[candidates[j],candidates[i]]}
 for(const center of candidates){
  if(counters.length>=2)break;
  const hexes=LARGE_ASTEROID_OFFSETS.map(([dq,dr])=>[center.q+dq,center.r+dr]);
  if(hexes.some(([q,r])=>q<0||q>=NQ||r<0||r>=NR||nearShip(q,r)||rocks.has(q+','+r)))continue;
  const ids=hexes.map(([q,r])=>q+','+r);
  ids.forEach(x=>rocks.add(x));
  counters.push({type:'large',hexes:ids});
 }
 if(counters.length!==2)throw Error('No room for two legal seven-hex asteroid counters');
 const sourceSeed=(Number(seed)>>>0)||1;
 const mixedSeed=Math.imul(sourceSeed^(sourceSeed>>>16),0x45d9f3b)>>>0;
 const total=2+10+mixedSeed%11;
 const singles=[];
 for(let q=5;q<=13;q++)for(let r=0;r<NR;r++)singles.push({q,r});
 for(let i=singles.length-1;i>0;i--){const j=Math.floor(random()*(i+1));[singles[i],singles[j]]=[singles[j],singles[i]]}
 for(const p of singles){
  if(counters.length>=total)break;
  const id=p.q+','+p.r;
  if(rocks.has(id)||nearShip(p.q,p.r))continue;
  rocks.add(id);counters.push({type:'small',hexes:[id]});
 }
 if(counters.length!==total)throw Error('Cannot place requested number of asteroid counters');
 return {hexes:[...rocks],counters};
}
function asteroidField(seed=1984,occupied=[]){
 return generateAsteroidField(seed,occupied).hexes;
}
const asteroidHexes=asteroidField(1984);const rockKey=(q,r)=>q+','+r;const rockCoords=p=>typeof p==='string'?p.split(',').map(Number):Array.isArray(p)?p:[p.q,p.r];const rocksFor=s=>new Set((s?.asteroids||[]).map(p=>{const [q,r]=rockCoords(p);return rockKey(q,r)}));
function hexLine(a,b){const n=distance(a,b),line=[];for(let i=1;i<n;i++){
 const t=i/n,x=a.q+(b.q-a.q)*t,z=a.r+(b.r-a.r)*t,y=-x-z;
 const rx0=Math.round(x+1e-7),ry0=Math.round(y+1e-7),rz0=Math.round(z-2e-7);
 let rx=rx0,ry=ry0,rz=rz0;
 const dx=Math.abs(rx-(x+1e-7)),dy=Math.abs(ry-(y+1e-7)),dz=Math.abs(rz-(z-2e-7));
 if(dx>dy&&dx>dz)rx=-ry-rz;else if(dy>dz)ry=-rx-rz;else rz=-rx-ry;
 line.push([rx,rz]);
}return line}
function blocked(a,b,rocks){return hexLine(a,b).some(([q,r])=>rocks.has(rockKey(q,r)))}
// Shared asteroid resolution for 1v1 and 2v2: one check per entered hex.
function asteroidCollision(ship,rocks,turn,side,step,speed,events){
 if(!rocks.has(rockKey(ship.q,ship.r)))return false;
 const salt=teamSide(side)==='host'?17:43;
 const index=side==='host2'||side==='guest2'?2:0;
 const d1=roll(turn*977+salt+index*271+step*97),d2=roll(turn*1877+salt+index*379+step*131);
 ship.asteroidChecks=(ship.asteroidChecks||0)+1;
 const hit=d1+d2<6;
 events.push(side.toUpperCase()+' ASTEROID HEX '+ship.q+','+ship.r+': 2D6 '+d1+'+'+d2+'='+(d1+d2)+' VS 6 '+(hit?'COLLISION':'CLEAR'));
 if(hit){
  ship.asteroidImpacts=(ship.asteroidImpacts||0)+1;
  if(ship.type==='swarm'){
   ship.dead=true;ship.hp=0;
   events.push('SWARM SHIP DESTROYED BY ASTEROID COLLISION AT '+ship.q+','+ship.r);
  }else{
   damageShip(ship,'collision',turn+step*19+index*43,side,events,Math.max(1,Math.min(5,speed)));
  }
 }
 return hit;
}
function missileBlast(out,rocks,target,hits,events,source){
 const rockHit=rocks.has(rockKey(target.q,target.r));
 for(const [slot,ship] of Object.entries(out.ships)){
  if(ship.dead)continue;
  if((rockHit&&ship.q===target.q&&ship.r===target.r)||(!rockHit&&distance(ship,target)<=1)){
   hits[slot].push('missile');
   events.push(source.toUpperCase()+' MISSILE BLAST → '+(teamSide(slot)==='host'?'STAR LEAGUE':'KO-DAN')+' '+slot.toUpperCase()+' AT '+ship.q+','+ship.r);
  }
 }
 if(rockHit){
  out.asteroids=(out.asteroids||[]).filter(p=>{const [q,r]=rockCoords(p);return q!==target.q||r!==target.r});
  rocks.delete(rockKey(target.q,target.r));
  events.push('ASTEROID DESTROYED BY PHOTON MISSILE AT '+target.q+','+target.r);
 }
}
function firingBlocked(a,b,rocks){return blocked(a,b,rocks)||(rocks.has(rockKey(a.q,a.r))&&rocks.has(rockKey(b.q,b.r)))}
const initial=(asteroids=false,seed=1984)=>({scenario:'duel',seed,asteroids:asteroids?asteroidField(seed,[{q:2,r:6},{q:16,r:6}]):[],turn:1,ships:{host:{q:2,r:6,d:0,hp:20,power:20,missiles:4,engine:0,aim:0,hull:0,pilot:0,gunner:0,laserLoss:0,particleLost:false,missileLost:false,dead:false},guest:{q:16,r:6,d:3,hp:20,power:20,missiles:4,engine:0,aim:0,hull:0,pilot:0,gunner:0,laserLoss:0,particleLost:false,missileLost:false,dead:false}},submitted:{host:false,guest:false},phase:'orders',log:['Skirmish initiated. Both pilots must submit orders.'],winner:null});

// Swarm mode keeps a single Gunstar under host control and fourteen individual
// Ko-Dan contacts under guest control. Each contact has its own sealed vector.
const isSwarm=s=>s?.scenario==='swarm';
const swarmIds=()=>Array.from({length:14},(_,i)=>'SW-'+String(i+1).padStart(2,'0'));
const newSwarmShip=(i)=>({type:'swarm',q:10+Math.floor(i/7)*2,r:3+(i%7),d:0,hp:20,power:20,missiles:0,engine:0,aim:0,hull:0,pilot:0,gunner:0,laserLoss:0,particleLost:true,missileLost:true,dead:false});
function initialSwarm(asteroids=false,seed=1984){
 const s=initial(false,seed);
 s.scenario='swarm';
 // FASA 1984 p.21: clear space places the Gunstar 5 hexes in and
 // the east-facing Swarm at x=10/12. With asteroids both teams
 // occupy opposite short edges and face one another (x=0 vs 16/18).
 s.ships.host={...s.ships.host,q:asteroids?0:5,r:6,d:0};
 s.fleet=Object.fromEntries(swarmIds().map((id,i)=>{
  const fighter=newSwarmShip(i);
  if(asteroids){fighter.q=16+2*Math.floor(i/7);fighter.d=3}
  return [id,fighter];
 }));
 s.ships.guest={...s.fleet['SW-01']};
 if(asteroids){
  const occupied=[s.ships.host,...Object.values(s.fleet)];
  s.asteroids=asteroidField(seed,occupied);
 }
 s.log=['SWARM MISSION: Gunstar versus fourteen Ko-Dan contacts. Guest plots each surviving fighter.'];
 return s;
}
function enemyContacts(s,side){if(!isSwarm(s))return [s.ships[side==='host'?'guest':'host']];return side==='host'?Object.values(s.fleet||{}).filter(v=>!v.dead):[s.ships.host]}
function activeFleet(s){return Object.entries(s.fleet||{}).filter(([,ship])=>!ship.dead)}

const battleRef=()=>doc(db,'rooms',room,'combat','state');
const orderRef=(turn,side,matchId=state?.matchId)=>doc(db,'rooms',room,'combatOrders',`${matchId||'legacy'}_${turn}_${side}`);
const targetOrderRef=(turn,side,matchId=state?.matchId)=>doc(db,'rooms',room,'combatOrders',`${matchId||'legacy'}_${turn}_${side}_target`);
function note(msg){$('status').textContent=msg}
function showBattleResult(){
 const panel=$('battleResult');if(!panel||!state)return;
 const finished=state.phase==='finished'||!!state.winner;
 panel.hidden=!finished;if(!finished)return;
 const winner=state.winner||'DRAW',draw=winner==='DRAW',won=winner===(teamSide(role)==='host'?'STAR LEAGUE':'KO-DAN');
 $('resultTitle').textContent=draw?'BATTLE ENDED IN A DRAW':won?'VICTORY · '+winner.replace('KO-DAN','DECK FIGHTER'):'DEFEAT · '+winner.replace('KO-DAN','DECK FIGHTER')+' WINS';
 $('resultTitle').style.color=draw?'#ffc65b':won?'#55f7ff':'#ff879b';
 $('resultDescription').textContent=draw?'Both sides have been defeated.':won?'Enemy forces defeated. You have won this skirmish.':'Your forces have been defeated. '+winner.replace('KO-DAN','DECK FIGHTER')+' wins the skirmish.';
}

function distance(a,b){return(Math.abs(a.q-b.q)+Math.abs(a.r-b.r)+Math.abs((a.q+a.r)-(b.q+b.r)))/2}
// The damage matrix and subsystem thresholds are adapted directly from game.html.
const damageRows=[['F1','F1','F1','E1','E1','P1'],['F2,W','F2,R','F2,S','E1,N','E1,H','P2'],['F3','F3','F3','E2','E2','P4'],['F4,W','F4,R','F4,S','E2,N','E2,H','P6'],['F5,W','F5,R','F5,S','E3,N','E3,H','P8'],['F1,X','F1,T','F1,L','E3,P10','K','D']];
function roll(seed){let x=(seed>>>0)||1;x^=x<<13;x^=x>>>17;x^=x<<5;return 1+(x>>>0)%6}
function crewThreshold(h){return h===3?8:h===4?10:h>=5?12:0}
function crewInjuryCheck(ship,crew,previous,turn,salt,events,side){
 const hits=ship[crew]||0,field=crew==='pilot'?'unconsciousPilot':'unconsciousGunner';
 if(hits>=6){ship[field]=0;return}
 if(hits<=2||hits<=previous)return;
 const threshold=crewThreshold(hits),a=roll(turn*659+salt+hits),b=roll(turn*661+salt+hits),sum=a+b;
 if(sum<threshold){ship[field]=2;events.push(side.toUpperCase()+' '+crew.toUpperCase()+' INJURY '+sum+' < '+threshold+' · UNCONSCIOUS NEXT TURN')}
 else events.push(side.toUpperCase()+' '+crew.toUpperCase()+' INJURY '+sum+' >= '+threshold+' · CONSCIOUS');
}
function recoverCrewOnline(ship,crew,turn,side,events){
 const field=crew==='pilot'?'unconsciousPilot':'unconsciousGunner',status=ship[field]||0;
 if(!status||(ship[crew]||0)>=6)return;
 if(status===2){ship[field]=1;events.push(side.toUpperCase()+' '+crew.toUpperCase()+' UNCONSCIOUS NEXT TURN');return}
 const threshold=crewThreshold(ship[crew]||0),salt=side==='host'?37:71,a=roll(turn*733+salt+(crew==='pilot'?1:2)),b=roll(turn*739+salt+(crew==='pilot'?1:2)),sum=a+b;
 if(sum>=threshold){ship[field]=0;events.push(side.toUpperCase()+' '+crew.toUpperCase()+' RECOVERS '+sum+' >= '+threshold)}
 else events.push(side.toUpperCase()+' '+crew.toUpperCase()+' STILL UNCONSCIOUS '+sum+' < '+threshold);
}

// Milestone 2: one end-of-turn status transition for 1v1 and 2v2.
// Mirrors local prepareTemporary(): stabilizer overrides steering; half speed
// precedes a deferred constant-speed restriction for two complete turns.
function prepareTemporaryOnline(ship,turn,side,events){
 const label=side.toUpperCase(),priorSpeed=ship.lastMove??0;
 ship.stabilizer=ship.nextStabilizer?1:0;
 if(ship.stabilizer){
  if(ship.nextRestrict)events.push(label+' STEERING RESTRICTION IGNORED · STABILIZER TAKES PRECEDENCE');
  ship.restrict=null;ship.deferredRestrict=0;
 }else{
  const options=['lockL','lockF','lockR','noL','noR'];
  const salt=side==='host'?11:side==='host2'?17:side==='guest'?37:53;
  ship.restrict=ship.nextRestrict?options[(roll(turn*333+salt)-1)%options.length]:null;
  ship.deferredRestrict=0;
 }
 const newSpeedLock=(ship.nextConstant||0)>0,newHalf=ship.nextHalf||0;
 ship.constant=null;
 if(newSpeedLock&&newHalf){
  ship.deferredSpeedTarget=priorSpeed;
  ship.deferredSpeedTurns=2;
  ship.deferredConstant=true;
  events.push(label+' SPEED CONFLICT · HALF SPEED FOR TWO TURNS, THEN SPEED LOCK '+priorSpeed);
 }else if(newSpeedLock){
  ship.constant=priorSpeed;
  ship.deferredConstant=false;
  ship.deferredSpeedTurns=0;
  ship.deferredSpeedTarget=null;
 }
 if((ship.deferredSpeedTurns||0)>0){
  ship.half=Math.max(1,newHalf);
  ship.deferredSpeedTurns--;
  ship.deferredConstant=true;
  events.push(label+' HALF SPEED ACTIVE · '+ship.deferredSpeedTurns+' RESTRICTED TURN(S) REMAIN');
 }else{
  ship.half=newHalf;
  if(ship.deferredConstant&&ship.deferredSpeedTarget!==null&&ship.deferredSpeedTarget!==undefined){
   ship.constant=ship.deferredSpeedTarget;
   ship.deferredConstant=false;
   ship.deferredSpeedTarget=null;
   events.push(label+' DEFERRED SPEED LOCK ACTIVE · '+ship.constant+' HEXES');
  }
 }
 ship.nextRestrict=0;ship.nextStabilizer=0;ship.nextConstant=0;ship.nextHalf=0;
 if(ship.restrict)events.push(label+' STEERING RESTRICTION ACTIVE · '+ship.restrict);
 if(ship.stabilizer)events.push(label+' STABILIZER DAMAGED · RANDOM MANOEUVRE EACH STEP');
 if(ship.half)events.push(label+' HALF SPEED · '+ship.half+' HIT(S)');
 if(ship.constant!==null&&ship.constant!==undefined)events.push(label+' CONSTANT SPEED · '+ship.constant+' HEXES');
}
function endTurnDamageOnline(ship,turn,side,events){
 recoverCrewOnline(ship,'pilot',turn,side,events);
 if(teamSide(side)==='host')recoverCrewOnline(ship,'gunner',turn,side,events);
 if(ship.life>0){
  ship.life--;
  events.push(side.toUpperCase()+' LIFE SUPPORT · '+ship.life+' TURN(S) REMAIN');
  if(ship.life===0){
   ship.pilot=6;
   ship.killedSpeed=ship.lastMove??0;
   ship.unconsciousPilot=0;
   events.push(side.toUpperCase()+' LIFE SUPPORT EXPIRED · PILOT KILLED');
  }
 }
 prepareTemporaryOnline(ship,turn,side,events);
 ship.powerPlantHitThisTurn=false;
}
function damageEffects(ship,before,side,events){
 const id=side==='host'?'GS-01':side==='host2'?'GS-02':side==='guest2'?'DF-02':'DF-01',engineArcs=Math.max(Math.floor((ship.engine||0)/2),Math.floor((ship.hull||0)/4)),movement=moveLimit(ship),targeting=Math.min(4,Math.max(engineArcs,ship.aim||0));
 if(ship.hull!==before.hull)events.push(id+' FUSELAGE +'+(ship.hull-before.hull)+' → '+ship.hull+'/20; mobility '+movement+' hexes; targeting +'+targeting+'.');
 if(ship.engine!==before.engine)events.push(id+' ENGINE +'+(ship.engine-before.engine)+' → '+ship.engine+'/10; max movement '+movement+' hexes.');
 if(ship.power!==before.power)events.push(id+' POWER '+before.power+' → '+ship.power+'; '+(ship.power===0?'SHIP DISABLED UNTIL RECHARGE.':'power plant damage recorded.'));
 if(ship.aim!==before.aim)events.push(id+' TARGETING COMPUTER DAMAGED: attack penalty now +'+targeting+'.');
 if((ship.nextRestrict||0)>(before.nextRestrict||0))events.push(id+' STEERING RESTRICTION pending for next turn.');
 if((ship.nextStabilizer||0)>(before.nextStabilizer||0))events.push(id+' STABILIZER DAMAGED: next turn heading randomized.');
 if((ship.nextHalf||0)>(before.nextHalf||0))events.push(id+' HALF SPEED restriction pending: '+ship.nextHalf+' hit(s), repeated ceiling-halving.');
 if((ship.nextConstant||0)>(before.nextConstant||0))events.push(id+' NO SPEED CHANGE restriction pending.');
 if(ship.pilot!==before.pilot||ship.gunner!==before.gunner)events.push(id+' CREW HIT: pilot '+ship.pilot+'/6; gunner '+ship.gunner+'/6.');
 if(ship.life&&!before.life)events.push(id+' LIFE SUPPORT DAMAGED: countdown '+ship.life+'.');
 if(ship.laserLoss!==before.laserLoss||ship.particleLost!==before.particleLost||ship.missileLost!==before.missileLost)events.push(id+' WEAPON DESTROYED: lasers lost '+(ship.laserLoss||0)+'; particle '+(ship.particleLost?'OFFLINE':'OK')+'; missiles '+(ship.missileLost?'OFFLINE':'OK')+'.');
 if(ship.dead&&!before.dead)events.push(id+' EXPLODES / REMOVED FROM ACTIVE PLAY.');
 if(ship.pilot>=6&&before.pilot<6&&!ship.dead)events.push(id+' PILOT KILLED — CRAFT CONTINUES AT PREVIOUS SPEED WITH RANDOM STABILIZER; GUNNER MAY STILL FIRE.');
}
function damageShip(ship,kind,turn,side,events,collisionTable=null){const before={...ship};const salt=teamSide(side)==='host'?19:47;const red=roll(turn*1009+salt),white=roll(turn*3001+salt),table=collisionTable??Math.max(1,Math.min(6,red+(kind==='particle'?1:kind==='missile'?-1:0))),code=damageRows[table-1][white-1];events.push(`${teamSide(side)==='host'?'STAR LEAGUE':'KO-DAN'} DAMAGE ${collisionTable?'COLLISION SPEED '+collisionTable:'RED '+red} WHITE ${white} → TABLE ${table}: ${code}`);for(const part of code.split(',')){const c=part[0],n=Number(part.slice(1))||1;if(c==='F')ship.hull=(ship.hull||0)+n;if(c==='E')ship.engine=(ship.engine||0)+n;if(c==='P'){ship.power=Math.max(0,(ship.power??20)-n);ship.powerPlantHitThisTurn=true}if(c==='T')ship.aim=(ship.aim||0)+1;if(c==='W'){const crew=teamSide(side)==='host'&&roll(turn*587+salt)>3?'gunner':'pilot';const previous=ship[crew]||0;ship[crew]=previous+1;crewInjuryCheck(ship,crew,previous,turn,salt,events,side)}if(c==='K'){const crew=teamSide(side)==='host'&&roll(turn*593+salt)>3?'gunner':'pilot';ship[crew]=6;if(crew==='pilot')ship.killedSpeed=ship.lastMove??0;ship[crew==='pilot'?'unconsciousPilot':'unconsciousGunner']=0}if(c==='D')ship.dead=true;if(c==='X'){const z=roll(turn*511+salt),maxLasers=teamSide(side)==='host'?2:3;if(z<=2){if((ship.laserLoss||0)<maxLasers)ship.laserLoss=(ship.laserLoss||0)+1;else events.push(side.toUpperCase()+' ALL LASER TURRETS ALREADY DESTROYED')}else if(z<=4){if(ship.particleLost)events.push(side.toUpperCase()+' PARTICLE CANNON ALREADY DESTROYED');ship.particleLost=true}else{if(ship.missileLost)events.push(side.toUpperCase()+' MISSILE RACK ALREADY DESTROYED');ship.missileLost=true}events.push(side.toUpperCase()+' WEAPON DESTRUCTION DIE '+z+' → '+(z<=2?'LASER':z<=4?'PARTICLE':'MISSILE'))}if(c==='L'){if(!ship.life)ship.life=6;else events.push(side.toUpperCase()+' REPEATED LIFE SUPPORT HIT · NO ADDITIONAL EFFECT')}if(c==='R')ship.nextRestrict=(ship.nextRestrict||0)+1;if(c==='S')ship.nextStabilizer=(ship.nextStabilizer||0)+1;if(c==='H')ship.nextHalf=(ship.nextHalf||0)+1;if(c==='N')ship.nextConstant=(ship.nextConstant||0)+1}ship.hp=Math.max(0,20-(ship.hull||0));if((ship.hull||0)>=20||(ship.engine||0)>=10)ship.dead=true;if(ship.dead)ship.hp=0;const name=side==='host'?'GS-01':side==='host2'?'GS-02':side==='guest2'?'DF-02':'DF-01';const changes=[['FUSELAGE','hull'],['ENGINE','engine'],['POWER','power'],['TARGETING','aim'],['PILOT','pilot'],['GUNNER','gunner'],['LASERS LOST','laserLoss'],['MISSILES','missiles']].filter(([,k])=>(ship[k]??0)!==(before[k]??0)).map(([label,k])=>label+' '+(before[k]??0)+' → '+(ship[k]??0));for(const [label,k] of [['PARTICLE CANNON','particleLost'],['MISSILE RACK','missileLost'],['DESTROYED','dead']])if(!!ship[k]!==!!before[k])changes.push(label+' '+(ship[k]?'YES':'NO'));for(const [label,k] of [['STEERING RESTRICTION','nextRestrict'],['STABILIZER','nextStabilizer'],['HALF SPEED','nextHalf'],['NO SPEED CHANGE','nextConstant'],['LIFE SUPPORT','life']])if((ship[k]??0)!==(before[k]??0))changes.push(label+' '+(before[k]??0)+' → '+(ship[k]??0));events.push(name+' DAMAGE RESULT: '+(changes.join(' · ')||'NO ADDITIONAL SYSTEM EFFECT'));damageEffects(ship,before,side,events);}

function cleanTurnHeadings(lines){
 const seen=new Set();
 return lines.filter(line=>{
  const match=/^TURN (\d+)(?: \/ .+)?$/.exec(line);
  if(!match)return true;
  if(seen.has(match[1]))return false;
  seen.add(match[1]);return true;
 });
}
function completedTurnLog(s,events,stage,winner,limit){
 const previous=s.log||[];
 let lines=[...events,...previous];
 if(stage==='fire'&&previous[0]===events[0]){
  // The movement snapshot already contains this turn's heading. Keep its
  // movement entries ahead of the firing results and preserve older turns.
  const marker=previous.indexOf('MOVEMENT COMPLETE · PILOTS MUST DECLARE WEAPON TARGETS');
  const nextTurn=previous.findIndex((line,i)=>i>0&&/^TURN \d+(?: \/ .+)?$/.test(line)&&line!==events[0]);
  const end=marker>=0&&(nextTurn<0||marker<nextTurn)?marker+1:nextTurn>=0?nextTurn:previous.length;
  lines=[...previous.slice(0,end),...events.slice(1),...previous.slice(end)];
 }
 const log=cleanTurnHeadings(lines).slice(0,limit);
 if(winner)log.unshift('BATTLE OVER: '+winner);
 return log;
}

function targetingSnapshot(out,orders,events){
 // Movement and asteroid collisions can decide the match before target declaration.
 const defeated=side=>{
  if(isSwarm(out))return side==='host'?(out.ships.host.dead||out.ships.host.pilot>=6):activeFleet(out).length===0;
  return activeSlots(out).filter(slot=>teamSide(slot)===side).every(slot=>out.ships[slot].dead||out.ships[slot].pilot>=6);
 };
 const hostGone=defeated('host'),guestGone=defeated('guest');
 if(hostGone||guestGone){
  out.winner=hostGone&&guestGone?'DRAW':hostGone?'KO-DAN':'STAR LEAGUE';
  out.phase='finished';
  out.submitted=Object.fromEntries(Object.keys(out.submitted).map(k=>[k,false]));
  out.log=['BATTLE OVER DURING MOVEMENT: '+out.winner,...events,...(out.log||[])].slice(0,150);
  return out;
 }
 out.phase='targeting';
 out.movementOrders=structuredClone(orders);
 out.submitted=Object.fromEntries(Object.keys(out.submitted).map(k=>[k,false]));
 out.log=cleanTurnHeadings([...events,'MOVEMENT COMPLETE · PILOTS MUST DECLARE WEAPON TARGETS',...(out.log||[])]).slice(0,150);
 return out;
}
const battleSlots=['host','guest','host2','guest2'];
const teamSide=slot=>slot.startsWith('host')?'host':'guest';
const activeSlots=s=>Object.keys(s.ships).filter(x=>battleSlots.includes(x));
const allOrdersSubmitted=s=>activeSlots(s).every(slot=>s.submitted[slot]===true);
function initialDoubles(asteroids=false,seed=1984){
 const s=initial(asteroids,seed);
 s.scenario='doubles';
 s.ships.host={...s.ships.host,q:2,r:4};
 s.ships.host2={...s.ships.host,q:2,r:9};
 s.ships.guest={...s.ships.guest,q:16,r:4};
 s.ships.guest2={...s.ships.guest,q:16,r:9};
 if(asteroids)s.asteroids=asteroidField(seed,Object.values(s.ships));
 s.submitted={host:false,guest:false,host2:false,guest2:false};
 s.log=['2v2 SKIRMISH: Four independently controlled fighters. Each pilot submits sealed orders.'];
 return s;
}
const weaponRanges={laser:10,particle:9,missile:8};
const weaponLabels={laser:'LASER',particle:'PARTICLE CANNON',missile:'PHOTON MISSILE'};
const weaponId=(kind,i)=>kind+(i+1);
// FASA 1984 p.19: a photon missile can deliberately target an asteroid hex.
const asteroidTargetId=(q,r)=>'asteroid:'+q+','+r;
function parseAsteroidTarget(id,rocks){
 if(typeof id!=='string'||!/^asteroid:\d+,\d+$/.test(id))return null;
 const [q,r]=id.slice(9).split(',').map(Number);
 return rocks.has(rockKey(q,r))?{q,r}:null;
}
function availableAsteroidTargets(battle,slot,order){
 const ship=battle.ships[slot];
 if(!ship||ship.dead)return [];
 const rocks=rocksFor(battle);
 const penalty=Math.min(4,Math.max(ship.aim||0,Math.floor((ship.engine||0)/2),Math.floor((ship.hull||0)/4)));
 return [...rocks].map(key=>{const [q,r]=key.split(',').map(Number);return {q,r,id:asteroidTargetId(q,r)}})
 .filter(target=>distance(ship,target)<=8&&distance(ship,target)>0&&
  [5,0,1].includes((facingToTarget(ship,target)-ship.d+6)%6)&&!blocked(ship,target,rocks)&&
  !(rocks.has(rockKey(ship.q,ship.r))))
 .map(target=>({id:target.id,range:distance(ship,target),toHit:5+distance(ship,target)-1+penalty+1}))
 .sort((a,b)=>a.toHit-b.toHit||a.id.localeCompare(b.id));
}
function weaponArc(slot,order,kind,i){if(kind!=='laser')return 0;if(teamSide(slot)==='host')return Number(order?.arc??0);if(i===2)return 3;return i===0?Number(order?.portLaserArc??0):Number(order?.starboardLaserArc??0)}
// Match the local game's separate pilot/gunner firing responsibilities.
function fireControlCrewReason(ship,slot){
 if(ship.dead)return 'SHIP DESTROYED';
 if(teamSide(slot)==='host'){
  if((ship.gunner||0)>=6)return 'GUNNER KILLED · NO FIRING';
  if(ship.unconsciousGunner===1)return 'GUNNER UNCONSCIOUS · NO FIRING';
 }else{
  if((ship.pilot||0)>=6)return 'PILOT KILLED · NO FIRING';
  if(ship.unconsciousPilot===1)return 'PILOT UNCONSCIOUS · NO FIRING';
 }
 if((ship.power??20)<=0)return 'NO POWER · WEAPONS DISABLED';
 return null;
}
function usableWeaponKinds(ship,slot,kinds){
 return kinds.filter(kind=>
  (kind!=='laser'||(teamSide(slot)==='host'?2:3)>(ship.laserLoss||0))&&
  (kind!=='particle'||!ship.particleLost)&&
  (kind!=='missile'||(!ship.missileLost&&(ship.missiles??0)>0))
 );
}
function weaponTargets(battle,slot,kind,i,arc=0,order=null){
 const ship=slot==='guest'&&isSwarm(battle)?null:battle.ships[slot];
 if(!ship||ship.dead)return [];
 const candidates=isSwarm(battle)?(teamSide(slot)==='host'?activeFleet(battle):[['host',battle.ships.host]]):activeSlots(battle).filter(enemy=>teamSide(enemy)!==teamSide(slot)).map(id=>[id,battle.ships[id]]);
 const gun=teamSide(slot)==='host',laserArc=weaponArc(slot,order||battle.movementOrders?.[slot]||{arc},kind,i);
 const allowed=({0:[5,0,1],1:[0,1,2],5:[4,5,0],3:[2,3,4]})[laserArc]||[];
 const rocks=rocksFor(battle);
 const targets=candidates.filter(([,enemy])=>!enemy.dead&&!firingBlocked(ship,enemy,rocks)&&distance(ship,enemy)<=weaponRanges[kind]&&allowed.includes((facingToTarget(ship,enemy)-ship.d+6)%6))
 .map(([id,enemy])=>{
  const base=kind==='laser'&&isSwarm(battle)&&teamSide(slot)==='guest'?4:kind==='laser'?3:kind==='particle'?4:5;
  const penalty=isSwarm(battle)?Math.min(4,ship.aim||0):Math.min(4,Math.max(ship.aim||0,Math.floor((ship.engine||0)/2),Math.floor((ship.hull||0)/4)));
  const toHit=base+Math.max(1,distance(ship,enemy))-1+penalty+(enemy.lastMove===0?-1:0)+(rocks.has(rockKey(ship.q,ship.r))?1:0)+(rocks.has(rockKey(enemy.q,enemy.r))?1:0);
  return {id,range:distance(ship,enemy),toHit};
 })
 ;
 return [...targets,...(kind==='missile'?availableAsteroidTargets(battle,slot,order):[])].sort((a,b)=>a.toHit-b.toHit||a.range-b.range||a.id.localeCompare(b.id));
}
function declaredTarget(battle,slot,order,kind,i,arc,legacyTarget){
 const selected=order.targets?.[weaponId(kind,i)];
 if(selected==='none')return null;
 const legal=weaponTargets(battle,slot,kind,i,arc,order).map(x=>x.id);
 if(order.targets)return legal.includes(selected)?selected:null;
 return legacyTarget||legal[0]||null;
}
function applyDoubles(s,orders,stage='full'){
 const out=structuredClone(s),events=['TURN '+s.turn+' / 2v2'],shots=[],hits=Object.fromEntries(battleSlots.map(x=>[x,[]])),rocks=rocksFor(out);
 const weapons={laser:{range:10,base:3},particle:{range:9,base:4},missile:{range:8,base:5}};
 if(stage!=='fire')for(const slot of battleSlots){
  const ship=out.ships[slot],order=orders[slot],label=slot.toUpperCase();
  if(ship.dead)continue;
  let steps=[];try{steps=parsePlan(order.plan||'');predict(ship,order.plan||'')}catch(e){events.push(label+' INVALID VECTOR: '+e.message)}
  if(ship.unconsciousPilot===1)steps=[];
  if(ship.pilot>=6)steps=Array(Math.min(moveLimit(ship),ship.killedSpeed??ship.lastMove??0)).fill('F');
  if(ship.stabilizer||ship.pilot>=6)steps=steps.map((_,i)=>{const d=roll(s.turn*1709+battleSlots.indexOf(slot)*47+i*79);return d<=2?'L':d<=4?'F':'R'});
  ship.lastMove=steps.length;
  for(let i=0;i<steps.length;i++){
   const [dq,dr]=dirs[ship.d];ship.q+=dq;ship.r+=dr;
   if(steps[i]==='L')ship.d=(ship.d+5)%6;
   if(steps[i]==='R')ship.d=(ship.d+1)%6;
   if(ship.q<0||ship.q>=NQ||ship.r<0||ship.r>=NR){ship.dead=true;ship.hp=0;events.push(label+' LEFT STARFIELD · LOST');break}
   if(rocks.has(rockKey(ship.q,ship.r))){
    asteroidCollision(ship,rocks,s.turn,slot,i,steps.length,events);
    if(ship.dead)break;
   }
  }
  events.push(label+' VECTOR '+(steps.join('')||'HOLD')+' · HEX '+ship.q+','+ship.r);
 }
 if(stage==='move')return targetingSnapshot(out,orders,events);
 // Snapshot post-movement positions. Damage from all attacks is deferred until every fighter fires.
 for(const slot of battleSlots){
  const ship=out.ships[slot],o=orders[slot],label=slot.toUpperCase();
  if(ship.dead||(teamSide(slot)==='host'?(ship.gunner>=6||ship.unconsciousGunner===1):(ship.pilot>=6||ship.unconsciousPilot===1)))continue;
  if(o.fire==='guard'){if(!(o.plan||'').length){ship.power=Math.min(20,(ship.power??20)+5);events.push(label+' RECHARGES +5 POWER')}continue}
  const enemies=battleSlots.filter(x=>teamSide(x)!==teamSide(slot)&&!out.ships[x].dead);
  const targetSlot=enemies.includes(o.target)?o.target:enemies[0];
  if(!targetSlot)continue;
  const kinds=(o.fire||'laser').split('+').filter(x=>weapons[x]);
  if(!kinds.length){if((o.plan||'').length&&ship.power>0)ship.power--;continue}
  if(ship.power<=0){events.push(label+' INSUFFICIENT POWER');continue}
  ship.power--;
  const cap=Math.max(1,3-Math.max(Math.floor((ship.engine||0)/4),Math.floor((ship.hull||0)/8)));
  let index=0;
  for(const kind of usableWeaponKinds(ship,slot,kinds).slice(0,cap)){
   if(kind==='particle'&&ship.particleLost||kind==='missile'&&ship.missileLost)continue;
   if(kind==='missile'&&ship.missiles<=0)continue;
   const count=kind==='laser'?Math.max(0,(teamSide(slot)==='host'?2:3)-(ship.laserLoss||0)):1;
   for(let i=0;i<count;i++){
    const arc=weaponArc(slot,o,kind,i);
    const chosen=declaredTarget(out,slot,o,kind,i,arc,targetSlot);
    if(!chosen)continue;
    const rockTarget=kind==='missile'?parseAsteroidTarget(chosen,rocks):null;
    if(rockTarget){
     const preview=availableAsteroidTargets(out,slot,o).find(t=>t.id===chosen);
     if(!preview){events.push(label+' PHOTON MISSILE → '+chosen+' NO FIRING SOLUTION');continue}
     const seed=s.turn*2654435761+battleSlots.indexOf(slot)*739+index++*7331+kind.length*131;
     const d1=roll(seed),d2=roll(seed+517),hit=d1+d2>=preview.toHit;
     shots.push({eventIndex:events.length,side:slot,kind,hit,from:{q:ship.q,r:ship.r},to:rockTarget});
     events.push(label+' PHOTON MISSILE → '+chosen+' 2D6 '+d1+'+'+d2+' VS '+preview.toHit+' '+(hit?'HIT':'MISS'));
     if(hit)missileBlast(out,rocks,rockTarget,hits,events,slot);
     ship.missiles--;
     continue;
    }
    const enemy=out.ships[chosen];
    if(!enemy){events.push(label+' INVALID TARGET '+chosen);continue}
    const relative=(facingToTarget(ship,enemy)-ship.d+6)%6;
    const allowed=({0:[5,0,1],1:[0,1,2],5:[4,5,0],3:[2,3,4]})[arc]?.includes(relative);
    const range=distance(ship,enemy);
    if(firingBlocked(ship,enemy,rocks)||range>weapons[kind].range||!allowed){events.push(label+' '+kind.toUpperCase()+' → '+chosen.toUpperCase()+' NO FIRING SOLUTION');continue}
    const seed=s.turn*2654435761+battleSlots.indexOf(slot)*739+index++*7331+kind.length*131;
    const d1=roll(seed),d2=roll(seed+517);
    const threshold=weapons[kind].base+Math.max(1,range)-1+Math.min(4,Math.max(ship.aim||0,Math.floor((ship.engine||0)/2),Math.floor((ship.hull||0)/4)))+(enemy.lastMove===0?-1:0)+(rocks.has(rockKey(ship.q,ship.r))?1:0)+(rocks.has(rockKey(enemy.q,enemy.r))?1:0);
    const hit=d1+d2>=threshold;
    shots.push({eventIndex:events.length,side:slot,kind,hit,from:{q:ship.q,r:ship.r},to:{q:enemy.q,r:enemy.r}});
    events.push(label+' '+kind.toUpperCase()+' → '+chosen.toUpperCase()+' 2D6 '+d1+'+'+d2+' VS '+threshold+' '+(hit?'HIT':'MISS'));
    if(hit){
     if(kind==='missile')missileBlast(out,rocks,enemy,hits,events,slot);else hits[chosen].push(kind);
    }
    if(kind==='missile')ship.missiles--;
   }
  }
 }
 for(const slot of battleSlots)for(let i=0;i<hits[slot].length;i++)damageShip(out.ships[slot],hits[slot][i],s.turn*10000+battleSlots.indexOf(slot)*1000+i*37+1,slot,events);
 for(const slot of battleSlots){
  const sh=out.ships[slot];endTurnDamageOnline(sh,s.turn,slot,events);
 }
 // A pilot casualty alone does not eliminate a fighter: the hull must be destroyed or leave the starfield.
 const defeated=side=>battleSlots.filter(x=>teamSide(x)===side).every(x=>out.ships[x].dead||out.ships[x].pilot>=6);
 out.winner=defeated('host')&&defeated('guest')?'DRAW':defeated('host')?'KO-DAN':defeated('guest')?'STAR LEAGUE':null;
 out.lastVolley={turn:s.turn,shots,events:[...events]};out.turn++;out.phase=out.winner?'finished':'orders';
 out.submitted=Object.fromEntries(battleSlots.map(x=>[x,false]));
 out.log=completedTurnLog(s,events,stage,out.winner,120);
 return out;
}

function apply(s,orders,stage='full'){
 if(s.scenario==='doubles')return applyDoubles(s,orders,stage);
 const out=structuredClone(s),events=[`TURN ${s.turn}`];
 if(isSwarm(s))return applySwarm(s,orders,stage);
 if(stage!=='fire')for(const side of ['host','guest']){
  const ship=out.ships[side],o=orders[side],label=teamSide(side)==='host'?'STAR LEAGUE':'KO-DAN',plan=o.plan??(o.move==='hold'?'':o.move);
  let steps;
  try{steps=parsePlan(plan);predict(ship,plan)}catch(e){events.push(label+' INVALID VECTOR: '+e.message+' · HOLD');steps=[]}
  if(ship.unconsciousPilot===1){steps=[];events.push(label+' PILOT UNCONSCIOUS · SHIP HOLDS POSITION')}
  if(ship.pilot>=6){steps=Array(Math.min(moveLimit(ship),ship.killedSpeed??ship.lastMove??0)).fill('F');events.push(label+' PILOT KILLED · UNCONTROLLED DRIFT '+steps.length+' HEXES')}
  if(ship.stabilizer||ship.pilot>=6){
   steps=steps.map((_,i)=>{const die=roll(s.turn*1709+(teamSide(side)==='host'?31:67)+i*79),cmd=die<=2?'L':die<=4?'F':'R';events.push(label+' STABILIZER DIE '+die+' → '+cmd);return cmd});
  }
  ship.lastMove=steps.length;
  const rocks=rocksFor(out);
  for(let i=0;i<steps.length;i++){
   const [dq,dr]=dirs[ship.d];ship.q+=dq;ship.r+=dr;
   if(steps[i]==='L')ship.d=(ship.d+5)%6;
   if(steps[i]==='R')ship.d=(ship.d+1)%6;
   if(ship.q<0||ship.q>=NQ||ship.r<0||ship.r>=NR){ship.dead=true;ship.hp=0;events.push(label+' LEFT STARFIELD · LOST');break}
   if(!rocks.has(rockKey(ship.q,ship.r)))continue;
   asteroidCollision(ship,rocks,s.turn,side,i,steps.length,events);
   if(ship.dead)break;
  }
  events.push(label+' VECTOR '+(steps.join('')||'HOLD')+' · HEX '+ship.q+','+ship.r+' · FACING '+ship.d);
 }
 if(stage==='move')return targetingSnapshot(out,orders,events);
 // All volleys use post-movement positions, with damage applied only after both sides fire.
 const firingRocks=rocksFor(out);
 const hits={host:[],guest:[]},shots=[],weaponData={laser:{range:10,base:3},particle:{range:9,base:4},missile:{range:8,base:5}};
 function dice(turn,side,kind,index){let x=(turn*2654435761+(teamSide(side)==='host'?101:307)+kind.split('').reduce((a,c)=>a+c.charCodeAt(0),0)+index*7331)>>>0;x^=x<<13;x^=x>>>17;x^=x<<5;return [1+(x>>>0)%6,1+((x>>>9)%6)]}
 function arcAllows(ship,enemy,arc){const relative=(facingToTarget(ship,enemy)-ship.d+6)%6;return ({0:[5,0,1],1:[0,1,2],5:[4,5,0],3:[2,3,4]})[arc]?.includes(relative)===true}
 for(const side of ['host','guest']){
  const ship=out.ships[side],enemySide=teamSide(side)==='host'?'guest':'host',enemy=out.ships[enemySide],o=orders[side],label=teamSide(side)==='host'?'STAR LEAGUE':'KO-DAN';
  const selection=o.fire??'laser';if(ship.dead||(teamSide(side)==='host'&&ship.gunner>=6)||ship.unconsciousGunner===1||(side==='guest'&&(ship.pilot>=6||ship.unconsciousPilot===1))){events.push(label+' CREW UNCONSCIOUS — WEAPONS DISABLED');continue}
  if(selection==='guard'){if((o.plan||'').length){events.push(label+' RECHARGE REQUIRES HOLD POSITION');continue}ship.power=Math.min(20,(ship.power??20)+5);events.push(label+' RECHARGES +5 POWER');continue}
  const kinds=selection.split('+').filter(k=>weaponData[k]);
  if(!kinds.length){if((o.plan||'').length&&ship.power>0){ship.power--;events.push(label+' MOVEMENT COSTS 1 POWER')}else events.push(label+' HOLDS POSITION / FIRE');continue}
  const cap=Math.max(1,3-Math.max(Math.floor((ship.engine||0)/4),Math.floor((ship.hull||0)/8)));
  const available=usableWeaponKinds(ship,side,kinds);
  const enabled=available.slice(0,cap);
  if(available.length>cap)events.push(label+' SYSTEM DAMAGE: ONLY '+cap+' WEAPON GROUPS POWERED');
  if((ship.power??20)<1){events.push(label+' INSUFFICIENT POWER · WEAPONS CANNOT FIRE');continue}
  // Local game charges one point for an active turn, not one point per weapon.
  ship.power=Math.max(0,ship.power-1);
  let shotIndex=0;
  for(const kind of enabled){
   if((kind==='particle'&&ship.particleLost)||(kind==='missile'&&ship.missileLost)){events.push(label+' '+kind.toUpperCase()+' OFFLINE');continue}
   if(kind==='missile'&&(ship.missiles??4)<1){events.push(label+' OUT OF MISSILES');continue}
   const n=kind==='laser'?Math.max(0,(teamSide(side)==='host'?2:3)-(ship.laserLoss||0)):1;
   for(let i=0;i<n;i++){
    const arc=weaponArc(side,o,kind,i);
    const chosen=declaredTarget(out,side,o,kind,i,arc,enemySide);
    if(!chosen)continue;
    const rockTarget=kind==='missile'?parseAsteroidTarget(chosen,firingRocks):null;
    if(rockTarget){
     const preview=availableAsteroidTargets(out,side,o).find(t=>t.id===chosen);
     if(!preview){events.push(label+' PHOTON MISSILE: NO FIRING SOLUTION');continue}
     const [d1,d2]=dice(s.turn,side,kind,shotIndex++);
     const hit=d1+d2>=preview.toHit;
     shots.push({eventIndex:events.length,side,kind,hit,from:{q:ship.q,r:ship.r},to:rockTarget});
     events.push(label+' PHOTON MISSILE → '+chosen+' 2D6 '+d1+'+'+d2+' VS '+preview.toHit+': '+(hit?'HIT':'MISS'));
     if(hit)missileBlast(out,firingRocks,rockTarget,hits,events,side);
     ship.missiles--;events.push(label+' PHOTON MISSILE EXPENDED · '+ship.missiles+' REMAINING');
     continue;
    }
    if(!out.ships[chosen]){events.push(label+' INVALID TARGET '+chosen);continue}
    const range=distance(ship,enemy),rocks=firingRocks;
    if(firingBlocked(ship,enemy,rocks)){events.push(label+' '+kind.toUpperCase()+' '+(i+1)+': ASTEROID BLOCKS LINE OF SIGHT');continue}
    if(range>weaponData[kind].range||!arcAllows(ship,enemy,arc)){events.push(label+' '+kind.toUpperCase()+' '+(i+1)+': NO FIRING SOLUTION ('+range+' HEXES / ARC)');continue}
    const [d1,d2]=dice(s.turn,side,kind,shotIndex++),target=weaponData[kind].base+Math.max(1,range)-1+Math.min(4,Math.max(ship.aim||0,Math.floor((ship.engine||0)/2),Math.floor((ship.hull||0)/4)))+(enemy.lastMove===0?-1:0)+(rocks.has(rockKey(ship.q,ship.r))?1:0)+(rocks.has(rockKey(enemy.q,enemy.r))?1:0),hit=d1+d2>=target;
    shots.push({eventIndex:events.length,side,kind,hit,from:{q:ship.q,r:ship.r},to:{q:enemy.q,r:enemy.r}});
    events.push(label+' '+kind.toUpperCase()+' '+(i+1)+' 2D6 '+d1+'+'+d2+'='+ (d1+d2)+' VS '+target+': '+(hit?'HIT':'MISS'));
    if(hit){
     if(kind==='missile')missileBlast(out,firingRocks,enemy,hits,events,side);else hits[enemySide].push(kind);
    }
    if(kind==='missile'){ship.missiles--;events.push(label+' PHOTON MISSILE EXPENDED · '+ship.missiles+' REMAINING')}
   }
  }
 }
 for(const side of ['host','guest'])for(let i=0;i<hits[side].length;i++){
  // Separate each hit's damage dice, including simultaneous missile splash.
  const hitSeed=s.turn*10000+(teamSide(side)==='host'?1000:5000)+i*37+1;
  damageShip(out.ships[side],hits[side][i],hitSeed,side,events);
 }
 for(const side of ['host','guest'])endTurnDamageOnline(out.ships[side],s.turn,side,events);
 const a=out.ships.host,b=out.ships.guest;
 out.winner=(a.dead||a.pilot>=6)&&(b.dead||b.pilot>=6)?'DRAW':a.dead||a.pilot>=6?'KO-DAN':b.dead||b.pilot>=6?'STAR LEAGUE':null;
 out.lastVolley={turn:s.turn,shots,events:[...events]};out.turn++;out.phase=out.winner?'finished':'orders';out.submitted={host:false,guest:false};
 out.log=completedTurnLog(s,events,stage,out.winner,90);
 return out;
}

function applySwarm(s,orders,stage='full'){
 const out=structuredClone(s),events=['TURN '+s.turn+' / 1v14 SWARM'],shots=[],rocks=rocksFor(out);
 const gun=out.ships.host,host=orders.host,guest=orders.guest;
 const fighters=activeFleet(out);
 // Each vessel plots independently, resolves each entered asteroid hex, and can leave the board.
 function travel(ship,plan,id,side,index){
  if(ship.dead)return;
  if(side==='host'&&ship.blossomRecharge){ship.lastMove=0;events.push('GS-01 DEATH BLOSSOM RECOVERY · NO MOVEMENT');return}
  let steps=[];
  try{steps=parsePlan(plan||'');predict(ship,plan||'')}
  catch(e){events.push(id+' INVALID VECTOR: '+e.message+' · HOLD');steps=[]}
  if(ship.unconsciousPilot===1){steps=[];events.push(id+' PILOT UNCONSCIOUS · HOLD')}
  if(ship.pilot>=6)steps=Array(Math.min(moveLimit(ship),ship.killedSpeed??ship.lastMove??0)).fill('F');
  if(ship.stabilizer||ship.pilot>=6)steps=steps.map((_,i)=>{const die=roll(s.turn*1709+index*47+i*79);return die<=2?'L':die<=4?'F':'R'});
  ship.lastMove=steps.length;
  for(let i=0;i<steps.length;i++){
   const [dq,dr]=dirs[ship.d];ship.q+=dq;ship.r+=dr;
   if(steps[i]==='L')ship.d=(ship.d+5)%6;
   if(steps[i]==='R')ship.d=(ship.d+1)%6;
   if(ship.q<0||ship.q>=NQ||ship.r<0||ship.r>=NR){ship.dead=true;ship.hp=0;events.push(id+' LEFT STARFIELD · LOST');break}
   if(rocks.has(rockKey(ship.q,ship.r))){
    // Distinct deterministic dice for all fourteen fighters.
    asteroidCollision(ship,rocks,s.turn+index*101,side,i,steps.length,events);
    if(ship.dead)break;
   }
  }
  events.push(id+' VECTOR '+(steps.join('')||'HOLD')+' · HEX '+ship.q+','+ship.r);
 }
 if(stage!=='fire'){
 // FASA sequence: Swarm ships move in numerical order, then the Gunstar.
 for(let i=0;i<fighters.length;i++){const [id,ship]=fighters[i];travel(ship,guest.fleetPlans?.[id]||'',id,'guest',i+1)}
 travel(gun,host.plan,'GS-01','host',0);
 }
 if(stage==='move')return targetingSnapshot(out,orders,events);
 const live=()=>activeFleet(out);
 // Record the complete volley before applying weapon damage, preserving simultaneous fire.
 const hits={host:[],...Object.fromEntries(swarmIds().map(id=>[id,[]]))};
 function shoot(attacker,defender,id,targetId,kind,index,side,arc=0){
  if(attacker.dead||defender.dead)return false;
  const range=distance(attacker,defender),max=kind==='laser'?10:kind==='particle'?9:8;
  if(range>max||firingBlocked(attacker,defender,rocks)||!arcAllowsSwarm(attacker,defender,arc))return false;
  const base=kind==='laser'?(side==='guest'?4:3):kind==='particle'?4:5;
  const a=roll(s.turn*733+index*79+(side==='host'?17:41)),b=roll(s.turn*1181+index*103+(side==='host'?23:53));
  const target=base+range-1+Math.min(4,attacker.aim||0)+(defender.lastMove===0?-1:0)+(rocks.has(rockKey(attacker.q,attacker.r))?1:0)+(rocks.has(rockKey(defender.q,defender.r))?1:0),hit=a+b>=target;
  shots.push({eventIndex:events.length,side,kind,hit,from:{q:attacker.q,r:attacker.r},to:{q:defender.q,r:defender.r}});
  events.push(id+' '+kind.toUpperCase()+' → '+targetId+': '+a+'+'+b+' VS '+target+' '+(hit?'HIT':'MISS'));
  if(hit){
   if(kind==='missile'){
    // Missile blast can damage friendly vessels as well as enemies.
    const rockHit=rocks.has(rockKey(defender.q,defender.r));
    for(const [slot,ship] of [['host',gun],...live()]){
     if(!ship.dead&&((rockHit&&ship.q===defender.q&&ship.r===defender.r)||(!rockHit&&distance(ship,defender)<=1)))hits[slot].push(kind);
    }
    if(rockHit){
     const key=rockKey(defender.q,defender.r);rocks.delete(key);out.asteroids=(out.asteroids||[]).filter(p=>{const [q,r]=rockCoords(p);return rockKey(q,r)!==key});
     events.push('MISSILE DESTROYS ASTEROID AT '+key);
    }
   }else hits[targetId==='GS-01'?'host':targetId].push(kind);
  }
  return true;
 }
 let i=0;
 for(const [id,ship] of live()){
  if(ship.power<=0||ship.pilot>=6||ship.unconsciousPilot===1||ship.gunner>=6||ship.unconsciousGunner===1)continue;
  ship.power=Math.max(0,ship.power-1);
  // FASA rules: each Ko-Dan Swarm Ship mounts ONE fixed forward laser.
  // The Deck Fighter's three-laser loadout must not be reused for Swarm Ships.
  const n=Math.max(0,1-(ship.laserLoss||0));
  for(let shot=0;shot<n;shot++)shoot(ship,gun,id,'GS-01','laser',++i*7+shot,'guest',0);
 }
 // FASA 1984 p.21: Swarm fires first. Only then may the Gunstar
 // activate Death Blossom. Six clockwise firing steps start one side
 // clockwise from its original facing and end at the original facing.
 const blossomRequested=host.fire==='blossom';
 const recoveringFromBlossom=!!gun.blossomRecharge;
 const blossomEligible=!gun.dead&&gun.gunner<6&&gun.unconsciousGunner!==1&&gun.power>=4&&gun.power<=10&&!gun.blossomRecharge;
 if(gun.blossomRecharge){
  // Mandatory recovery turn: no movement, weapon fire or alternate orders.
  if(!gun.powerPlantHitThisTurn){
   gun.power=Math.min(20,gun.power+5);
   events.push('GS-01 MANDATORY DEATH BLOSSOM RECHARGE +5 POWER');
  }else events.push('GS-01 DEATH BLOSSOM RECHARGE INTERRUPTED');
  gun.blossomRecharge=false;
 }else if(blossomRequested&&blossomEligible){
  const originalFacing=gun.d;
  // Each entry grants one optional photon missile at that orientation.
  // All functioning lasers and the particle cannon fire automatically.
  const missileAt=Array.isArray(host.blossomMissiles)?host.blossomMissiles:[];
  let shotIndex=0;
  events.push('GS-01 ACTIVATES DEATH BLOSSOM · SIX CLOCKWISE FACINGS');
  for(let rotation=0;rotation<6;rotation++){
   gun.d=(gun.d+1)%6;
   events.push('GS-01 DEATH BLOSSOM ROTATION '+(rotation+1)+'/6 · HEADING '+gun.d);
   const declarations=host.blossomTargets?.[rotation]||{};
   const laserArc=host.blossomArcs?.[rotation];
   const selectedArc=[0,1,5].includes(laserArc)?laserArc:0;
   for(const kind of ['laser','particle','missile']){
    if(kind==='particle'&&gun.particleLost||kind==='missile'&&(gun.missileLost||gun.missiles<=0||missileAt[rotation]!==true))continue;
    const count=kind==='laser'?Math.max(0,2-(gun.laserLoss||0)):1;
    for(let weapon=0;weapon<count;weapon++){
     const arc=kind==='laser'?selectedArc:0;
     const candidates=live().filter(([,ship])=>distance(gun,ship)<=(kind==='laser'?10:kind==='particle'?9:8)&&!firingBlocked(gun,ship,rocks)&&arcAllowsSwarm(gun,ship,arc));
     candidates.sort((a,b)=>distance(gun,a[1])-distance(gun,b[1])||a[0].localeCompare(b[0]));
     const declared=declarations[weaponId(kind,weapon)];
     if(declared==='none')continue;
     const targetId=declared===undefined?candidates[0]?.[0]:candidates.find(([id])=>id===declared)?.[0];
     if(!targetId)continue;
     const target=out.fleet[targetId],previousShots=shots.length;
     const before=Object.fromEntries(live().map(([id])=>[id,hits[id].length]));
     shoot(gun,target,'GS-01',targetId,kind,++shotIndex,'host',arc);
     if(shots.length===previousShots)continue;
     if(kind==='missile')gun.missiles--;
     if(shots[shots.length-1].hit){
      // Missile blast also kills *adjacent* Swarm ships when not contained
      // by an asteroid; all kills take effect before the next gun fires.
      for(const [id,ship] of live()){
       if(hits[id].length>(before[id]??0)){
        ship.dead=true;ship.hp=0;hits[id]=[];
        events.push(id+' DESTROYED DURING DEATH BLOSSOM');
       }
      }
     }
    }
   }
  }
  gun.d=originalFacing;
  gun.power=0;gun.blossomRecharge=true;
  events.push('GS-01 DEATH BLOSSOM FINISHED · POWER 0 · NEXT TURN MUST RECHARGE');
 }else if(blossomRequested){
  events.push('GS-01 DEATH BLOSSOM UNAVAILABLE · REQUIRES 4–10 POWER AND OPERATIONAL GUNNER');
 }
 const selected=(host.fire||'none').split('+').filter(k=>['laser','particle','missile'].includes(k));
 if(recoveringFromBlossom||blossomRequested){/* Death Blossom or recovery already handled above. */}
 else if(host.fire==='guard'&&!(host.plan||'').length){gun.power=Math.min(20,gun.power+5);events.push('GS-01 RECHARGES +5 POWER')}
 else if(!gun.dead&&gun.power>0&&gun.gunner<6&&gun.unconsciousGunner!==1){
  if(selected.length||host.plan){gun.power=Math.max(0,gun.power-1)}
  const cap=Math.max(1,3-Math.max(Math.floor((gun.engine||0)/4),Math.floor((gun.hull||0)/8)));
  let idx=0;
  for(const kind of selected.slice(0,cap)){
   if(kind==='particle'&&gun.particleLost||kind==='missile'&&(gun.missileLost||!gun.missiles))continue;
   const n=kind==='laser'?Math.max(0,2-(gun.laserLoss||0)):1;
   for(let i=0;i<n;i++){
    const arc=kind==='laser'?Number(host.arc??0):0;
    const candidates=live().filter(([,ship])=>distance(gun,ship)<=(kind==='laser'?10:kind==='particle'?9:8)&&!firingBlocked(gun,ship,rocks)&&arcAllowsSwarm(gun,ship,arc));
    candidates.sort((a,b)=>distance(gun,a[1])-distance(gun,b[1])||a[0].localeCompare(b[0]));
    const chosen=declaredTarget(out,'host',host,kind,i,arc,candidates[0]?.[0]);
    if(!chosen)continue;
    const rockTarget=kind==='missile'?parseAsteroidTarget(chosen,rocks):null;
    if(rockTarget){
     const preview=availableAsteroidTargets(out,'host',host).find(t=>t.id===chosen);
     if(!preview)continue;
     const shotIndex=idx++,a=roll(s.turn*733+shotIndex*79+17),b=roll(s.turn*1181+shotIndex*103+23);
     const hit=a+b>=preview.toHit;
     shots.push({eventIndex:events.length,side:'host',kind:'missile',hit,from:{q:gun.q,r:gun.r},to:rockTarget});
     events.push('GS-01 PHOTON MISSILE → '+chosen+': '+a+'+'+b+' VS '+preview.toHit+' '+(hit?'HIT':'MISS'));
     if(hit){
      for(const [id,ship] of [['host',gun],...live()]){
       if(!ship.dead&&ship.q===rockTarget.q&&ship.r===rockTarget.r)hits[id].push('missile');
      }
      const rock=rockKey(rockTarget.q,rockTarget.r);
      rocks.delete(rock);
      out.asteroids=(out.asteroids||[]).filter(p=>{const [q,r]=rockCoords(p);return rockKey(q,r)!==rock});
      events.push('MISSILE DESTROYS ASTEROID AT '+rock);
     }
     gun.missiles=Math.max(0,gun.missiles-1);
     continue;
    }
    const defender=out.fleet[chosen];if(!defender||defender.dead)continue;
    shoot(gun,defender,'GS-01',chosen,kind,idx++,'host',arc);
    if(kind==='missile')gun.missiles=Math.max(0,gun.missiles-1);
   }
  }
 }
 // Apply damage only after every vessel has completed its firing opportunity.
 for(const [id,kinds] of Object.entries(hits)){
  const ship=id==='host'?gun:out.fleet[id],side=id==='host'?'host':'guest';
  if(!ship||!kinds.length)continue;
  // FASA Swarm Ship rule: any successful hit destroys it outright.
  // Damage to the Gunstar still uses the normal damage tables.
  if(id!=='host'){
   ship.dead=true;ship.hp=0;
   events.push(id+' DESTROYED — SWARM SHIP ELIMINATED BY ONE HIT');
   continue;
  }
  for(let i=0;i<kinds.length&&!ship.dead;i++)damageShip(ship,kinds[i],s.turn*97+i*37,side,events);
 }
 // Every mode now uses the same FASA end-of-turn crew, life-support,
 // steering and deferred-speed transitions. Surviving Swarm craft
 // rarely carry damage because one successful weapon hit destroys them.
 for(const [id,ship] of [['GS-01',gun],...Object.entries(out.fleet)]){
  if(!ship.dead)endTurnDamageOnline(ship,s.turn,id==='GS-01'?'host':'guest',events);
 }
 const fleetGone=activeFleet(out).length===0;
 const gunLost=gun.dead||gun.pilot>=6;
 out.winner=gunLost&&fleetGone?'DRAW':gunLost?'KO-DAN':fleetGone?'STAR LEAGUE':null;
 out.lastVolley={turn:s.turn,shots,events:[...events]};out.turn++;out.phase=out.winner?'finished':'orders';out.submitted={host:false,guest:false};
 out.log=completedTurnLog(s,events,stage,out.winner,150);
 return out;
}
function arcAllowsSwarm(ship,enemy,arc){const relative=(facingToTarget(ship,enemy)-ship.d+6)%6;return ({0:[5,0,1],1:[0,1,2],5:[4,5,0],3:[2,3,4]})[arc]?.includes(relative)===true}

let visualEffects=null;function draw(positions=null,battle=state){const state=visualEffects?.before||battle;const c=$('map'),ctx=c.getContext('2d');ctx.clearRect(0,0,c.width,c.height);const R=Math.max(8,Math.min((c.width-36)/(Math.sqrt(3)*(NQ+NR/2)),(c.height-32)/(1.5*NR+.5)))*mapZoom,OX=c.width/2-Math.sqrt(3)*(NQ/2+NR/4)*R,OY=c.height/2-1.5*(NR-1)/2*R;const point=(q,r)=>[OX+R*Math.sqrt(3)*(q+r/2),OY+R*1.5*r];const hexPaint=(q,r,fill,stroke='#1e4d63',width=1)=>{const [x,y]=point(q,r);ctx.beginPath();for(let i=0;i<6;i++){const a=Math.PI/3*i+Math.PI/6,px=x+R*.97*Math.cos(a),py=y+R*.97*Math.sin(a);i?ctx.lineTo(px,py):ctx.moveTo(px,py)}ctx.closePath();if(fill){ctx.fillStyle=fill;ctx.fill()}ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke()};for(let q=0;q<NQ;q++)for(let r=0;r<NR;r++){const [x,y]=point(q,r);ctx.beginPath();for(let i=0;i<6;i++){const a=Math.PI/180*(60*i-30),px=x+R*Math.cos(a),py=y+R*Math.sin(a);i?ctx.lineTo(px,py):ctx.moveTo(px,py)}ctx.closePath();ctx.strokeStyle='#1e4d63';ctx.stroke()}if(!state)return;
 // Match local game's translucent forward laser and particle sectors and
 // cyan projected destination. Preview is deliberately local-only, not shared.
 const previewing=state.phase==='orders'&&role&&!state.submitted?.[role];
 const resolvedTargeting=state.phase==='targeting'&&role;
 let highlightedShip=null;
 if(!isSwarm(state)&&role&&(previewing||resolvedTargeting)){
  const pilot=positions?.[role]||state.ships[role];let projected=pilot;
  // Orders: preview the vector. Targeting: use the ship's resolved hex,
  // not the committed vector as a second movement from the new position.
  if(previewing){try{projected=predict(pilot,$('plan').value.trim().toUpperCase())}catch(e){}}
  highlightedShip=projected;
  const laserArc=teamSide(role)==='host'?Number($('arc').value):0;
  if(showTacticalArcs){
   for(let q=0;q<NQ;q++)for(let r=0;r<NR;r++){
    const h={q,r},d=distance(projected,h);if(!d)continue;
    if(d<=10&&arcAllowsSwarm(projected,h,laserArc))hexPaint(q,r,'rgba(65,242,255,.14)','rgba(96,211,225,.07)',.5);
    if(d<=9&&arcAllowsSwarm(projected,h,0))hexPaint(q,r,'rgba(255,198,91,.08)','rgba(96,211,225,.07)',.5);
   }
  }
 }
 for(const asteroid of (state.asteroids||[])){const [q,r]=rockCoords(asteroid);const [x,y]=point(q,r);ctx.save();ctx.translate(x,y);ctx.beginPath();ctx.moveTo(-R*.7,-R*.4);ctx.lineTo(-R*.3,-R*.8);ctx.lineTo(R*.5,-R*.6);ctx.lineTo(R*.8,0);ctx.lineTo(R*.4,R*.7);ctx.lineTo(-R*.5,R*.6);ctx.closePath();ctx.fillStyle='#61472f';ctx.strokeStyle='#ffc65b';ctx.lineWidth=1.7;ctx.shadowColor='#d5964c';ctx.shadowBlur=9;ctx.fill();ctx.stroke();ctx.shadowBlur=0;ctx.restore()}for(const side of activeSlots(state)){if(side==='guest'&&isSwarm(state))continue;const sh=state.ships[side];if(sh.dead)continue;const pos=positions?.[side]||sh,[x,y]=point(pos.q,pos.r);const color=teamSide(side)==='host'?'#52f5ff':'#ff667d';ctx.save();ctx.translate(x,y);ctx.rotate((pos.d??(teamSide(side)==='host'?0:3))*Math.PI/3);ctx.shadowColor=color;ctx.shadowBlur=13;ctx.beginPath();ctx.moveTo(R*.68,0);ctx.lineTo(-R*.43,-R*.43);ctx.lineTo(-R*.22,0);ctx.lineTo(-R*.43,R*.43);ctx.closePath();ctx.fillStyle=teamSide(side)==='host'?'#1a768c':'#922b4c';ctx.fill();ctx.strokeStyle=color;ctx.lineWidth=1.8;ctx.stroke();ctx.restore();ctx.fillStyle=color;ctx.font='bold 12px monospace';ctx.textAlign='center';ctx.fillText(side==='host'?'GS-01':side==='host2'?'GS-02':side==='guest2'?'DF-02':'DF-01',x,y-R*.78);ctx.font='11px monospace';ctx.fillText(`${sh.hp}/20`,x,y+R*.95);ctx.textAlign='left'}
 // Draw the outline AFTER the ship, so it sits on the actual fighter hex
 // instead of appearing as an offset empty-hex marker during fire control.
 if(highlightedShip&&!state.ships[role]?.dead){
  const actual=resolvedTargeting?(positions?.[role]||state.ships[role]):highlightedShip;
  hexPaint(actual.q,actual.r,null,'#6bf9db',2.4);
 }
 if(isSwarm(state)){for(const [id,sh] of Object.entries(state.fleet||{})){if(sh.dead)continue;const pos=positions?.[id]||sh,[x,y]=point(pos.q,pos.r);ctx.save();ctx.translate(x,y);ctx.rotate((pos.d||0)*Math.PI/3);ctx.beginPath();ctx.moveTo(15,0);ctx.lineTo(-11,-9);ctx.lineTo(-7,0);ctx.lineTo(-11,9);ctx.closePath();ctx.fillStyle='#922b4c';ctx.strokeStyle='#ff667d';ctx.lineWidth=1.5;ctx.fill();ctx.stroke();ctx.restore();ctx.fillStyle='#ff9aaa';ctx.font='10px monospace';ctx.textAlign='center';ctx.fillText(id,x,y-18);ctx.textAlign='left'}}if(visualEffects){const {shots,progress}=visualEffects;const shotCount=shots.length;const P=point;for(const [shotIndex,shot] of shots.entries()){const shotProgress=Math.min(1,Math.max(0,progress*shotCount-shotIndex));if(shotProgress<=0||shotProgress>=1)continue;const [ax,ay]=P(shot.from.q,shot.from.r),[bx,by]=P(shot.to.q,shot.to.r),dx=bx-ax,dy=by-ay,dist=Math.hypot(dx,dy)||1,nx=-dy/dist,ny=dx/dist,offset=shot.hit?0:Math.min(32,dist*.16),tx=bx+nx*offset,ty=by+ny*offset,color=shot.kind==='laser'?'#55f7ff':shot.kind==='particle'?'#ffc65b':'#ff5c77';ctx.save();ctx.strokeStyle=color;ctx.fillStyle=color;ctx.shadowColor=color;ctx.shadowBlur=22;if(shot.kind==='missile'){const t=Math.min(1,Math.max(0,(shotProgress-.05)/.75));const x=ax+(tx-ax)*t,y=ay+(ty-ay)*t;ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(x,y);ctx.stroke();ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fill()}else if(shotProgress<.78){ctx.globalAlpha=shot.kind==='laser'?(Math.sin(shotProgress*70)>-.3?1:.25):.85;ctx.lineWidth=shot.kind==='particle'?6:3;ctx.beginPath();ctx.moveTo(ax,ay);ctx.lineTo(tx,ty);ctx.stroke()}if(shot.hit&&shotProgress>.72){ctx.globalAlpha=Math.max(0,1-(shotProgress-.72)/.28);ctx.beginPath();ctx.arc(bx,by,7+(shotProgress-.72)*65,0,Math.PI*2);ctx.strokeStyle='#fff1b6';ctx.lineWidth=3;ctx.stroke()}ctx.restore()}} }
function animateTurn(before,after){
 if(animation)cancelAnimationFrame(animation);
 visualEffects=null;
 const start=performance.now(),moveDuration=650,fireDuration=2400,shots=after.lastVolley?.turn===before.turn?(after.lastVolley.shots||[]):[];
 function frame(now){
  const elapsed=now-start;
  if(elapsed<moveDuration){
   const t=Math.min(1,elapsed/moveDuration),ease=t*t*(3-2*t),positions={};
   for(const side of activeSlots(after)){if(side==='guest'&&isSwarm(after))continue;const a=before.ships[side]||after.ships[side],b=after.ships[side];positions[side]={q:a.q+(b.q-a.q)*ease,r:a.r+(b.r-a.r)*ease,d:t<.5?a.d:b.d}}if(isSwarm(after))for(const [id,b] of Object.entries(after.fleet||{})){const a=before.fleet?.[id]||b;positions[id]={q:a.q+(b.q-a.q)*ease,r:a.r+(b.r-a.r)*ease,d:t<.5?a.d:b.d}}
   draw(positions);
  }else if(shots.length&&elapsed<moveDuration+fireDuration){
   visualEffects={shots,progress:Math.min(1,(elapsed-moveDuration)/fireDuration)};draw();
  }else{visualEffects=null;animation=null;draw();return}
  animation=requestAnimationFrame(frame);
 }
 animation=requestAnimationFrame(frame);
}

let fireReplay=null;
function openFiringLog(){
 $('flightCommandPanel').open=false;$('fireControlSection').open=false;$('missionLogSection').open=true;
 $('moveSubmit').disabled=true;$('submit').disabled=true;
}
function stopFireReplay(){
 if(fireReplay)fireReplay.cancel?.();
 fireReplay=null;if(animation)cancelAnimationFrame(animation);animation=null;visualEffects=null;
}
function beginFireReplay(before,after){
 stopFireReplay();
 const replay={before,turn:after.turn,cancel:null};fireReplay=replay;
 openFiringLog();$('battleResult').hidden=true;
 $('quickTurn').textContent='TURN '+before.turn+' · RESOLVING FIRE';
 $('quickOpponent').textContent='WEAPON FIRE · RESOLVING';
 note('RESOLVING WEAPON FIRE · SEE MISSION LOG');
 const append=createLiveLog($('log'),before.log||[],line=>line.replaceAll('KO-DAN','DECK FIGHTER'),before.turn);
 visualEffects={shots:[],progress:0,before};draw();
 replay.cancel=runFirePlayback({before,after,onEvent:beat=>{
  append(beat);if(!beat.shot)return;
  playCombatSound(beat.shot);
  if(animation)cancelAnimationFrame(animation);
  const start=performance.now();
  function frame(now){
   if(fireReplay!==replay)return;
   const progress=Math.min(1,(now-start)/850);
   visualEffects={shots:[beat.shot],progress,before};draw();
   if(progress<1)animation=requestAnimationFrame(frame);else{animation=null;visualEffects={shots:[],progress:0,before};draw()}
  }
  animation=requestAnimationFrame(frame);
 },onComplete:()=>{
  if(fireReplay!==replay)return;
  stopFireReplay();lastCommandSectionPhase=null;render();
  $('log').scrollTop=0;
 }});
}
document.addEventListener('pointerdown',unlockCombatAudio,{capture:true});
document.addEventListener('keydown',unlockCombatAudio,{capture:true});
// Host-operated CPU account: separate anonymous Firebase identity with its own
// legal team slot and sealed combat orders. Humans still use the normal flow.
async function initializeComputerPilot(roomData){
 computerPilots=[];
 if(!roomOwner)return;
 for(let i=0;i<2;i++){
  try{
   const app=initializeApp(firebaseConfig,i===0?'starfighter-ai-pilot':'starfighter-ai-pilot-2');
   const auth=getAuth(app),db=getFirestore(app);
   if(location.hostname==='127.0.0.1'&&new URLSearchParams(location.search).has('emulator')){
    connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});
    connectFirestoreEmulator(db,'127.0.0.1',8080);
   }
   // Restore the same named-app anonymous identity that joined in the lobby.
   // Signing in again unconditionally may replace the stored CPU UID and
   // leave the battle waiting for an opponent that can no longer submit.
   if(typeof auth.authStateReady==='function')await auth.authStateReady();
   const user=auth.currentUser||(await signInAnonymously(auth)).user;
   const slot=battleSlots.find(x=>roomData[x==='host'?'hostUid':x==='guest'?'guestUid':x+'Uid']===user.uid);
   if(slot)computerPilots.push({slot,auth,db});
  }catch(err){console.warn('Computer pilot '+(i+1)+' unavailable',err)}
 }
}

function computerPlan(battle,slot){
 const ship=battle.ships[slot];
 const threats=activeSlots(battle).filter(x=>teamSide(x)!==teamSide(slot)&&!battle.ships[x].dead).map(x=>battle.ships[x]);
 return chooseComputerVector(ship,threats,rocksFor(battle),battle.turn);
}
function chooseComputerVector(ship,threats,rocks,turn=1){
 if(!ship||ship.dead||(ship.pilot||0)>=6||ship.unconsciousPilot===1||!threats.length)return '';
 const moves=Math.min(5,moveLimit(ship));
 let best='',bestScore=-Infinity,paths=[''],fallback=null;
 for(let n=0;n<=moves;n++){
  const next=[];
  for(const plan of paths){
   // Enumerate even invalid prefixes: a constant-speed lock makes shorter
   // vectors illegal but a complete vector can still be legal.
   if(n<moves)for(const command of ['F','L','R'])next.push(plan+command);
   let end;try{end=predict(ship,plan);if(fallback===null)fallback=plan}catch{continue}
   let q=ship.q,r=ship.r,d=ship.d,hazard=0,offboard=false;
   for(const command of plan){
    const [dq,dr]=dirs[d];q+=dq;r+=dr;
    if(q<0||q>=NQ||r<0||r>=NR){offboard=true;break}
    if(rocks.has(rockKey(q,r)))hazard+=15;
    if(command==='L')d=(d+5)%6;else if(command==='R')d=(d+1)%6;
   }
   if(offboard)continue;
   const score=Math.max(...threats.map(target=>{
    const range=distance(end,target),relative=(facingToTarget(end,target)-end.d+6)%6;
    const enemyRelative=(facingToTarget(target,end)-(target.d??0)+6)%6;
    const forward=[5,0,1].includes(relative),enemyForward=[5,0,1].includes(enemyRelative);
    // Close when distant; at combat range maneuver for usable firing arcs
    // and avoid the opposing forward arc. A moving target is harder to hit.
    const rangeScore=range>4?-(range-4)*1.7:range<3?-(3-range)*2:0;
    const facingScore=forward?1.2:relative===2||relative===4?-1.8:-3;
    const cover=firingBlocked(end,target,rocks)?-3:0;
    return rangeScore+facingScore+cover+(enemyForward?0:1.1)-(range===0?8:0);
   }))-hazard+(plan.length?3:0)+plan.length*.13;
   // Deterministic turn-dependent tie-break, not dependent on human orders.
   const tie=plan.length?((turn+plan.split('').reduce((v,c)=>v*3+({F:0,L:1,R:2}[c]),0))%7)*.005:0;
   if(score+tie>bestScore){bestScore=score+tie;best=plan}
  }
  paths=next;
 }
 // A ship forced to maintain speed may have no in-bounds route. Still
 // submit a legal vector and let the authoritative rules resolve its fate.
 return bestScore===-Infinity?(fallback||''):best;
}
function computerOrders(battle,slot){
 const ship=battle.ships[slot],lowPower=(ship.power??20)<=4;
 let mayHold=true;try{predict(ship,'')}catch{mayHold=false}
 const plan=lowPower&&mayHold?'':computerPlan(battle,slot);
 if(lowPower&&mayHold)return {plan:'',fire:'guard',arc:0,portLaserArc:0,starboardLaserArc:0,fleetPlans:{},target:''};
 let projected;try{projected=predict(ship,plan)}catch{projected=ship}
 const threats=activeSlots(battle).filter(x=>teamSide(x)!==teamSide(slot)&&!battle.ships[x].dead).map(x=>battle.ships[x]);
 const target=threats.sort((a,b)=>distance(projected,a)-distance(projected,b))[0];
 const relative=target?(facingToTarget(projected,target)-projected.d+6)%6:0;
 const arc=[5,0,1].includes(relative)?0:[0,1,2].includes(relative)?1:[4,5,0].includes(relative)?5:3;
 const portLaserArc=[4,5].includes(relative)?5:0,starboardLaserArc=[1,2].includes(relative)?1:0;
 const missileUseful=target&&!ship.missileLost&&(ship.missiles??0)>0&&distance(projected,target)<=7&&(ship.power??20)>6;
 const fire=(ship.power??20)>0?'laser+particle'+(missileUseful?'+missile':''):'none';
 return {plan,fire,arc,portLaserArc,starboardLaserArc,fleetPlans:{},target:''};
}
function computerTargets(battle,slot){
 const ship=battle.ships[slot],movement=battle.movementOrders?.[slot]||{};
 const kinds=(movement.fire||'laser+particle').split('+').filter(x=>['laser','particle','missile'].includes(x));
 const cap=Math.max(1,3-Math.max(Math.floor((ship.engine||0)/4),Math.floor((ship.hull||0)/8)));
 const usable=usableWeaponKinds(ship,slot,kinds).slice(0,cap),targets={};
 if(movement.fire==='guard')return {fire:'guard',targets};
 for(const kind of usable){
  const count=kind==='laser'?Math.max(0,(teamSide(slot)==='host'?2:3)-(ship.laserLoss||0)):1;
  for(let i=0;i<count;i++){
   const arc=weaponArc(slot,movement,kind,i);
   const options=weaponTargets(battle,slot,kind,i,arc,movement);
   const viable=options.filter(t=>!t.id.startsWith('asteroid:')&&t.toHit<=10);
   if(kind==='missile')viable.sort((a,b)=>a.range-b.range||a.toHit-b.toHit||a.id.localeCompare(b.id));
   const preferred=viable[0];
   targets[weaponId(kind,i)]=preferred?.id||'none';
  }
 }
 return {fire:movement.fire||'laser+particle',targets};
}
async function submitComputerOrder(battle,pilot){
 if(!pilot?.auth?.currentUser||!battle||battle.winner||!['orders','targeting'].includes(battle.phase)||battle.submitted?.[pilot.slot])return;
 const key=[battle.matchId,battle.turn,battle.phase,pilot.slot].join(':');
 if(computerSubmissions.has(key))return;
 computerSubmissions.add(key);
 try{
  const slot=pilot.slot,uidComputer=pilot.auth.currentUser.uid,stage=battle.phase;
  const ref=doc(pilot.db,'rooms',room,'combatOrders',battle.matchId+'_'+battle.turn+'_'+slot+(stage==='targeting'?'_target':''));
  const order=stage==='orders'?computerOrders(battle,slot):computerTargets(battle,slot);
  const data={owner:uidComputer,turn:battle.turn,...order};
  const batch=writeBatch(pilot.db);
  batch.set(ref,data);
  batch.update(doc(pilot.db,'rooms',room,'combat','state'),{['submitted.'+slot]:true});
  await batch.commit();
 }catch(err){console.warn('CPU submission failed',err);note('COMPUTER PILOT: '+(err?.message||String(err)))}
 finally{computerSubmissions.delete(key)}
}

async function initialize(){if(!room||!/^[A-HJ-NP-Z2-9]{8}$/.test(room)){note('Missing room code. Create or join a room in the lobby first.');return}const rs=await getDoc(doc(db,'rooms',room));if(!rs.exists()){note('Room not found.');return}const r=rs.data();role=battleSlots.find(slot=>r[slot==='host'?'hostUid':slot==='guest'?'guestUid':slot+'Uid']===uid)||null;roomOwner=(r.ownerUid||r.hostUid)===uid;pilotNames=Object.fromEntries(battleSlots.map(slot=>[slot,r[slot+'Name']||slot.toUpperCase()]));if(!role){note('You are not a member of this room.');return}$('identity').textContent=`ROOM ${room} // ${pilotNames[role]} // ${teamSide(role)==='host'?'GUNSTAR':'DECK FIGHTER'}`;const participants=battleSlots.filter(slot=>r[slot==='host'?'hostUid':slot==='guest'?'guestUid':slot+'Uid']);const hosts=participants.filter(slot=>teamSide(slot)==='host').length,guests=participants.length-hosts;if(r.scenario==='swarm'||hosts!==guests||!hosts||!participants.every(slot=>r[slot+'Ready'])){note('Battle launch blocked: teams must be even and connected.');location.replace('./index.html#room='+room);return}if(roomOwner)await initializeComputerPilot(r);if(roomOwner)await runTransaction(db,async t=>{const snap=await t.get(battleRef());if(!snap.exists()||(['ended','finished'].includes(snap.data().phase)&&snap.data().seed!==r.seed)||(snap.data().turn===1&&snap.data().phase==='orders'&&!Object.values(snap.data().submitted||{}).some(Boolean)&&(!!snap.data().asteroids?.length!==!!r.asteroids||(!!r.asteroids&&JSON.stringify((snap.data().asteroids||[]).map(p=>{const [q,r]=rockCoords(p);return rockKey(q,r)}).sort())!==JSON.stringify(generateAsteroidField(Number.isInteger(r.seed)&&r.seed>=1?r.seed:1984).sort()))||snap.data().scenario!==(hosts===2?'doubles':'duel')||snap.data().seed!==(Number.isInteger(r.seed)&&r.seed>=1?r.seed:1984)))){const seed=Number.isInteger(r.seed)&&r.seed>=1&&r.seed<=4294967295?r.seed:1984;const fresh=hosts===2?initialDoubles(!!r.asteroids,seed):initial(!!r.asteroids,seed);fresh.asteroids=(fresh.asteroids||[]).map(p=>{const [q,r]=rockCoords(p);return rockKey(q,r)});t.set(battleRef(),{...fresh,matchId:crypto.randomUUID()})}});unsubscribe=onSnapshot(battleRef(),snap=>{if(!snap.exists()){note('Waiting for host to initialize skirmish...');const canvas=$('map'),ctx=canvas.getContext('2d');ctx.fillStyle='#091c27';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#ffc65b';ctx.font='bold 24px monospace';ctx.textAlign='center';ctx.fillText('WAITING FOR HOST TO INITIALIZE BATTLE',canvas.width/2,canvas.height/2);ctx.textAlign='left';return}const incoming=snap.data();if(incoming.phase==='ended'){location.replace('./index.html#room='+room);return}const old=state;state=incoming;if(!old||incoming.turn!==old.turn||incoming.scenario!==old.scenario){lastOrderError='';swarmPlans={};selectedSwarm='SW-01';rechargeQueued=false;$('plan').value='';targetDraftKey=''}if(old&&(incoming.phase!==old.phase||incoming.turn!==old.turn))resolutionError='';if(fireReplay&&(incoming.turn!==fireReplay.turn||incoming.phase!=='orders'&&incoming.phase!=='finished'||incoming.matchId!==old?.matchId))stopFireReplay();if(old&&incoming.turn>old.turn&&incoming.lastVolley?.turn===old.turn&&incoming.matchId===old.matchId){$('plan').value='';rechargeQueued=false;beginFireReplay(old,incoming)}else if(old&&incoming.phase==='targeting'&&old.phase==='orders'){lastOrderError='';render();animateTurn(old,incoming)}else render();if(roomOwner)for(const pilot of computerPilots)void submitComputerOrder(incoming,pilot)},e=>note(`SYNC ERROR: ${e.message}`))}
let lastTurn=0,autoAttemptTurn='',targetDraft={},targetDraftKey='',resolutionError='';
function movementWarnings(ship){
 const messages=[];
 const maximum=moveLimit(ship),turns=turnLimit(ship),base=ship.type==='swarm'?3:5;
 if(maximum<base)messages.push('Reduced speed: '+maximum+' of '+base+' movement steps available due to damage or speed restrictions.');
 if(turns<3)messages.push('Reduced steering: '+turns+' of 3 turns available.');
 if(ship.stabilizer)messages.push('STABILIZER DAMAGED: heading may be randomized during movement.');
 if(ship.restrict==='noL')messages.push('LEFT TURN DISABLED by steering damage.');
 if(ship.restrict==='noR')messages.push('RIGHT TURN DISABLED by steering damage.');
 if(ship.restrict==='lockL')messages.push('STEERING LOCKED: LEFT vectors only.');
 if(ship.restrict==='lockR')messages.push('STEERING LOCKED: RIGHT vectors only.');
 if(ship.restrict==='lockF')messages.push('STEERING LOCKED: FORWARD vectors only.');
 if(ship.constant!==null&&ship.constant!==undefined)messages.push('CONSTANT SPEED: exactly '+Math.min(ship.constant,maximum)+' movement steps required.');
 if((ship.pilot||0)>=6)messages.push('PILOT KILLED: movement is uncontrolled.');
 if(ship.unconsciousPilot===1)messages.push('PILOT UNCONSCIOUS: cannot plot movement.');
 if(ship.half)messages.push('HALF-SPEED RESTRICTION: level '+ship.half+'.');
 return messages;
}
function updateMovementGuidance(){
 if(!state||!role)return;
 const ship=isSwarm(state)&&role==='guest'?(state.fleet?.[selectedSwarm]||state.ships.guest):state.ships[role];
 const plan=$('plan').value.trim().toUpperCase(),maximum=moveLimit(ship),turns=turnLimit(ship);
 const plannedSteps=plan.length;
 const plannedTurns=[...plan].filter(x=>x==='L'||x==='R').length;
 $('allowedMoves').textContent=Math.max(0,maximum-plannedSteps)+' / '+maximum;
 $('allowedTurns').textContent=ship.stabilizer?'RANDOM':Math.max(0,turns-plannedTurns)+' / '+turns;
 const warnings=movementWarnings(ship);
 const warningEl=$('movementRestrictions');
 warningEl.replaceChildren();
 for(const warning of warnings){
  const p=document.createElement('p');p.textContent=warning;warningEl.appendChild(p);
 }
 warningEl.className='movement-restrictions'+(warnings.some(x=>/KILLED|UNCONSCIOUS|LOCKED|DISABLED/.test(x))?' critical':warnings.length?' warning':'');
 const canEdit=state.phase==='orders'&&!state.submitted[role]&&!state.winner&&!locked;
 for(const cmd of ['F','L','R']){
  const button=$('add'+cmd);
  if(!canEdit||plan.length>=maximum){button.disabled=true;continue}
  try{predict(ship,plan+cmd);button.disabled=false}catch(e){
   // A speed-lock requires a complete vector; allow partial prefixes that can
   // still be completed to the required length.
   button.disabled=!/Constant-speed damage requires/.test(e.message);
  }
 }
 $('undoPlan').disabled=!canEdit||!plan.length;
 $('clearPlan').disabled=!canEdit||!plan.length;
 $('plan').disabled=false;
 $('plan').readOnly=!canEdit;
}
let lastCommandSectionPhase=null;
function renderPhaseGuide(){
 if(!state||!role)return;
 const phase=state.phase,movement=phase==='orders';
 if(phase!==lastCommandSectionPhase){
  if(phase==='targeting'){$('flightCommandPanel').open=false;$('fireControlSection').open=true}
  if(movement){$('flightCommandPanel').open=true;$('fireControlSection').open=true}
  if(phase==='finished'){$('flightCommandPanel').open=false;$('fireControlSection').open=false}
  lastCommandSectionPhase=phase;
 }
 $('movementControls').hidden=false;
 $('arcSettings').hidden=!movement;
 $('swarmControls').hidden=!movement||!(isSwarm(state)&&role==='guest');
 $('phaseLabel').textContent=movement?'MOVEMENT · PLOT VECTOR':phase==='targeting'?'TARGETING · ASSIGN WEAPONS':phase==='finished'?'BATTLE COMPLETE':'RESOLVING · STANDBY';
 $('moveCommitWrap').hidden=!movement;
 $('fireCommitWrap').hidden=movement;
 $('phaseHelp').textContent=movement?'Damage-adjusted limits and steering restrictions appear below.':phase==='targeting'?'Select the target for each weapon, then lock your assignments.':'Orders are locked; the battle result is shown on the starfield.';
 const self=isSwarm(state)&&role==='guest'?(state.fleet?.[selectedSwarm]||state.ships.guest):state.ships[role];
 const shipId=isSwarm(state)&&role==='guest'?(selectedSwarm||'SWARM FIGHTER'):role==='host'?'GS-01':role==='host2'?'GS-02':role==='guest'?'DF-01':'DF-02';
 $('quickTurn').textContent='TURN '+state.turn+' · '+(movement?'MOVEMENT':phase==='targeting'?'TARGETING':phase.toUpperCase());
 const opponents=activeSlots(state).filter(slot=>teamSide(slot)!==teamSide(role));
 const sealed=opponents.filter(slot=>state.submitted[slot]).length;
 const opponentLabel=teamSide(role)==='host'?'DECK FIGHTER':'GUNSTAR';
 $('quickOpponent').textContent=opponentLabel+' · '+(opponents.length===1?(sealed?'LOCKED':'PLANNING'):sealed+'/'+opponents.length+' LOCKED');
 $('quickOpponent').className=sealed===opponents.length&&sealed>0?'order-locked':'order-pending';
 $('quickShip').textContent=shipId+' · '+(pilotNames[role]||'PILOT');
 $('quickResources').textContent='POWER '+(self.power??0)+'/20 · HULL '+(self.hp??0)+'/20 · MISSILES '+(self.missiles??0);
 updateMovementGuidance();
}
function renderTargetChoices(){
 const stage=state?.phase==='targeting';
 $('targetingPanel').hidden=!stage;
 if(!stage){const sealed=locked||!!state?.submitted?.[role];$('arc').disabled=teamSide(role)==='guest'||sealed;$('portLaserArc').disabled=teamSide(role)==='host'||sealed;$('starboardLaserArc').disabled=teamSide(role)==='host'||sealed;$('recharge').disabled=!!state?.submitted?.[role];return}
 if(!role)return;
 const key=state.matchId+':'+state.turn+':'+role;
 if(targetDraftKey!==key){targetDraftKey=key;targetDraft={};
  const movement=state.movementOrders?.[role]||{};
  rechargeQueued=movement.fire==='guard';
  for(const kind of ['laser','particle','missile'])$(kind).checked=(movement.fire||'laser+particle').split('+').includes(kind);
 }
 const movement=state.movementOrders?.[role]||{};
 const arc=Number(movement.arc??0);
 $('arc').value=String(arc);
 $('portLaserArc').value=String(movement.portLaserArc??0);
 $('starboardLaserArc').value=String(movement.starboardLaserArc??0);
 $('portLaserArc').disabled=true;$('starboardLaserArc').disabled=true;
 $('arc').disabled=true;
 $('recharge').disabled=!!state.submitted[role]||(movement.plan||'').length>0;
 $('plan').disabled=true;
 const gun=teamSide(role)==='host',swarmGuest=isSwarm(state)&&role==='guest',ship=state.ships[role];
 const laserCount=Math.max(0,(gun?2:3)-(ship.laserLoss||0));
 const groups=[...Array.from({length:laserCount},(_,i)=>['laser',i]),['particle',0],['missile',0]];
 const cap=Math.max(1,3-Math.max(Math.floor((ship.engine||0)/4),Math.floor((ship.hull||0)/8)));
 const requested=['laser','particle','missile'].filter(x=>$(x).checked);
 const selected=usableWeaponKinds(ship,role,requested).slice(0,cap);
 const crewReason=fireControlCrewReason(ship,role);
 const rows=[];
 if(crewReason)rows.push('<small class="critical-fire-warning">'+crewReason+' · TARGETS UNAVAILABLE</small>');
 for(const [kind,i] of groups){
  if(swarmGuest||crewReason)continue;
  if(!selected.includes(kind))continue;
  if((kind==='particle'&&ship.particleLost)||(kind==='missile'&&(ship.missileLost||ship.missiles<=0)))continue;
  const id=weaponId(kind,i),legal=weaponTargets(state,role,kind,i,arc,movement);
  if(!(id in targetDraft))targetDraft[id]=defaultWeaponTarget(kind,legal);
  if(targetDraft[id]!=='none'&&!legal.some(t=>t.id===targetDraft[id]))targetDraft[id]=defaultWeaponTarget(kind,legal);
  const title=kind==='laser'?('LASER '+(i+1)):weaponLabels[kind];
  const opts=[['none','HOLD FIRE'],...legal.map(t=>[t.id,targetDescription(state,t.id)+' · '+t.range+' HEXES · TO HIT '+t.toHit])];
  rows.push('<label style="display:grid;gap:5px"><strong>'+title+'</strong><select class="target-assignment" data-weapon="'+id+'">'+opts.map(([v,l])=>'<option value="'+v+'"'+(targetDraft[id]===v?' selected':'')+'>'+l+'</option>').join('')+'</select></label>');
 }
 if(swarmGuest){rows.push('<small>Swarm ships have only one opposing Gunstar. Each surviving ship fires automatically if it has a legal firing solution.</small>')}
 else if(!rows.length)rows.push('<small>No powered and available weapons selected. You can commit HOLD FIRE.</small>');
 $('weaponTargetRows').innerHTML=rows.join('');
 for(const input of $('weaponTargetRows').querySelectorAll('select.target-assignment'))input.onchange=()=>{targetDraft[input.dataset.weapon]=input.value};
}

// Permanent, tactical-first 1v1/2v2 status cards. Rules engine remains authoritative.
const hudPaths={
 hull:'<path d="M12 2 20 6v6c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6z"/>',
 power:'<path d="m13 2-9 11h7l-1 9 10-12h-7z"/>',
 move:'<path d="M4 18 17 5m-9 0h9v9"/>',
 turn:'<path d="M20 11a8 8 0 1 0-3 7M20 5v6h-6"/>',
 laser:'<path d="M3 21 21 3M10 3h11v11"/>',
 particle:'<circle cx="12" cy="12" r="4"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4M4 4l3 3m10 10 3 3M20 4l-3 3M7 17l-3 3"/>',
 missile:'<path d="m5 19 4-1 9-9-3-3-9 9-1 4zm10-13 3-3 3 3-3 3M7 17l-3 4"/>',
 pilot:'<circle cx="12" cy="8" r="4"/><path d="M4 21v-3c0-5 16-5 16 0v3"/>',
 aim:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 1v4m0 14v4M1 12h4m14 0h4"/>',
 lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
 alert:'<path d="m12 2 10 19H2zM12 9v5m0 3h.01"/>',
 engine:'<path d="M4 12h4l3-7 4 14 3-7h2M2 4h4m12 0h4M2 20h4m12 0h4"/>',
 steer:'<path d="M12 20V9m0 0-5 5m5-5 5 5M4 5h16"/>',
 arc:'<path d="M4 17a10 10 0 0 1 16 0M12 17V7m-4 7 4 3 4-3"/>',
 channel:'<path d="M4 6h16M4 12h16M4 18h16M8 3v6m8 0v6m-8 3v6m8-6v6"/>',
 gyro:'<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="5" ry="9"/><path d="M3 12h18"/>',
 crew:'<circle cx="12" cy="7" r="3"/><path d="M6 21v-4a6 6 0 0 1 12 0v4M3 4h3m12 0h3"/>',
 life:'<path d="M3 12h3l3-7 5 14 3-7h4"/>',
 asteroid:'<path d="m8 2 8 1 6 7-3 9-9 3-8-8 2-9z"/>',
 clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>'
};
function hudIcon(name){return '<svg class="hud-icon" viewBox="0 0 24 24" aria-hidden="true">'+(hudPaths[name]||hudPaths.alert)+'</svg>'}
function hudShipName(slot){return slot.startsWith('host')?'GUNSTAR '+(slot==='host2'?'02':'01'):'DECK FIGHTER '+(slot==='guest2'?'02':'01')}
function hudCrewStatus(ship,key){
 const hits=ship[key]||0,unconscious=ship[key==='pilot'?'unconsciousPilot':'unconsciousGunner']||0;
 if(hits>=6)return 'KILLED';
 if(unconscious===2)return 'UNCONSCIOUS · NEXT TURN';
 if(unconscious===1)return 'UNCONSCIOUS · RECOVERY';
 return hits?'WOUNDED '+hits+'/6':'FIT';
}
function hudTile([icon,value,label,detail,condition='ok']){
 // Every tile carries its mechanical impact in visible text; title/aria
 // provide the full explanation to hover, focus and assistive technology.
 const description=label+': '+value+(detail?' · '+detail:'');
 return '<div class="hud-tile '+condition+'" title="'+escapeHtml(description)+'" aria-label="'+escapeHtml(description)+'">'+
  hudIcon(icon)+'<strong>'+escapeHtml(value)+'</strong><span>'+escapeHtml(label)+'</span>'+
  (detail?'<small>'+escapeHtml(detail)+'</small>':'')+'</div>';
}
function hudGroup(label,tiles){
 return '<div class="hud-group"><div class="hud-subtitle">'+label+'</div><div class="hud-tile-grid">'+tiles.map(hudTile).join('')+'</div></div>';
}
function hudCard(slot,ship,isEnemy,isFriendly=false){
 const gun=teamSide(slot)==='host',maxLasers=gun?2:3,engine=ship.engine||0,hull=ship.hull||0;
 const mobilityArcs=Math.max(Math.floor(engine/2),Math.floor(hull/4));
 const lostChannels=Math.max(Math.floor(engine/4),Math.floor(hull/8));
 const channels=Math.max(1,3-lostChannels);
 const aimPenalty=Math.min(4,Math.max(mobilityArcs,ship.aim||0));
 const hp=Math.max(0,ship.hp??(20-hull));
 const noGun=gun&&(ship.gunner>=6||ship.unconsciousGunner===1),noPilot=!gun&&(ship.pilot>=6||ship.unconsciousPilot===1);
 const noFire=!!ship.dead||noGun||noPilot||(ship.power??20)<=0;
 const steer={noL:'NO LEFT',noR:'NO RIGHT',lockL:'LEFT ONLY',lockR:'RIGHT ONLY',lockF:'STRAIGHT'};
 const steering=ship.pilot>=6?'UNCONTROLLED':ship.stabilizer?'RANDOM':steer[ship.restrict]||'FREE';
 const speed=ship.constant!=null?'LOCK '+ship.constant:ship.half?'HALF ×'+ship.half:'NORMAL';
 const committedArcs=(state?.movementOrders?.[slot]||{});
 // For the local pilot, arc selection is editable during movement. After
 // sealing, show the committed arcs shared with all pilots.
 const selecting=slot===role&&state?.phase==='orders'&&!state.submitted?.[slot];
 const field=(id,fallback)=>selecting&&typeof document!=='undefined'&&document.getElementById(id)?Number(document.getElementById(id).value):Number(committedArcs[id]??fallback);
 const arcNames={0:'FWD',1:'STBD',5:'PORT',3:'AFT'};
 const chosenArc=arcNames[field('arc',0)]||'FWD';
 const portArc=arcNames[field('portLaserArc',0)]||'FWD';
 const starboardArc=arcNames[field('starboardLaserArc',0)]||'FWD';
 const pending=[
  ...(ship.nextRestrict?['STEERING']:[]),
  ...(ship.nextStabilizer?['GYRO']:[]),
  ...(ship.nextHalf?['HALF ×'+ship.nextHalf]:[]),
  ...(ship.nextConstant?['SPEED LOCK']:[]),
  ...(ship.deferredConstant?['DEFER '+(ship.deferredSpeedTurns||0)+'T']:[])
 ];
 const core=[
  ['hull',hp+'/20','HULL',hull?'FUSELAGE '+hull+'/20':'INTACT',ship.dead?'offline':hull?'damaged':'ok'],
  ['power',String(ship.power??20),'POWER',ship.power<=0?'WEAPONS OFF':(ship.power??20)<=5?'LOW':'AVAILABLE',(ship.power??20)<=0?'offline':(ship.power??20)<=5?'caution':'ok']
 ];
 const movement=[
  ['move',String(moveLimit(ship)),'MOVE','HEX / TURN',moveLimit(ship)<5?'damaged':'ok'],
  ['turn',String(turnLimit(ship)),'TURNS','MAX TURNING',turnLimit(ship)<3?'damaged':'ok'],
  ['engine',engine+'/10','ENGINE',mobilityArcs?mobilityArcs+' ARC(S) LOST':'VECTOR NOMINAL',engine?'damaged':'ok'],
  ['steer',steering,'STEERING',ship.stabilizer?'DIRECTION 1D6':ship.restrict?'RESTRICTED':'NO RESTRICTION',steering==='FREE'?'ok':ship.pilot>=6?'offline':'damaged'],
  ['lock',speed,'SPEED',ship.constant!=null?'EXACT MOVES':ship.half?'REDUCED SPEED':'UNRESTRICTED',speed==='NORMAL'?'ok':'damaged'],
  ['gyro',ship.stabilizer?'RANDOM':'OK','STABILIZER',ship.stabilizer?'HEADING PER HEX':'OPERATIONAL',ship.stabilizer?'damaged':'ok']
 ];
 const lasers=Math.max(0,maxLasers-(ship.laserLoss||0)),ammo=ship.missiles??4;
 const weapons=[
  ['laser',lasers+'/'+maxLasers,'LASERS',ship.laserLoss?'MOUNT DAMAGE':'OPERATIONAL',lasers===0?'offline':ship.laserLoss?'damaged':'ok'],
  ['particle',ship.particleLost?'OFF':'ON','PARTICLE',ship.particleLost?'DESTROYED':'OPERATIONAL',ship.particleLost?'offline':'ok'],
  ['missile',ship.missileLost?'OFF':String(ammo),'PHOTON',ship.missileLost?'RACK DESTROYED':'MISSILES REMAIN',ship.missileLost?'offline':ammo===0?'caution':'ok'],
  ...(gun?[
   ['arc',chosenArc,'LASER ARC',lasers+'/2 MOUNTS ACTIVE',lasers===0?'offline':lasers<2||lostChannels?'damaged':'ok']
  ]:[
   ['arc',portArc,'L1 ARC','FWD / PORT',lasers<1?'offline':lostChannels?'damaged':'ok'],
   ['arc',starboardArc,'L2 ARC','FWD / STBD',lasers<2?'offline':lostChannels?'damaged':'ok'],
   ['arc','AFT','L3 ARC','FIXED REAR',lasers<3?'offline':lostChannels?'damaged':'ok']
  ]),
  ['channel',channels+'/3','CHANNELS',lostChannels?lostChannels+' LOST':'POWERED GROUPS',channels<3?'damaged':'ok'],
  ['aim','+'+aimPenalty,'TARGET','TO ATTACK ROLL',aimPenalty?'damaged':'ok']
 ];
 const crew=[
  ['pilot',hudCrewStatus(ship,'pilot'),'PILOT','INJURY '+(ship.pilot||0)+'/6',ship.pilot>=6?'offline':ship.pilot||ship.unconsciousPilot?'damaged':'ok'],
  ...(gun?[['crew',hudCrewStatus(ship,'gunner'),'GUNNER','INJURY '+(ship.gunner||0)+'/6',ship.gunner>=6?'offline':ship.gunner||ship.unconsciousGunner?'damaged':'ok']]:[]),
  ['life',ship.life?ship.life+' TURNS':'OK','LIFE SUPPORT',ship.life?'FAILURE':'OPERATIONAL',ship.life?'damaged':'ok'],
  ['alert',noFire?'DISABLED':'READY','FIRE STATUS',noFire?'CANNOT FIRE':'SYSTEMS READY',noFire?'offline':'ok'],
  ['clock',pending.join(' / ')||'NONE','NEXT TURN',pending.length?'PENDING DAMAGE':'NO PENDING EFFECTS',pending.length?'damaged':'ok'],
  ['asteroid',(ship.asteroidChecks||0)+' / '+(ship.asteroidImpacts||0),'ASTEROIDS','CHECKS / IMPACTS',(ship.asteroidImpacts||0)>0?'damaged':'ok']
 ];
 return '<article class="hud-vessel'+(isEnemy?' enemy':isFriendly?' friendly':'')+(ship.dead?' destroyed':'')+'" aria-label="'+(isEnemy?'Enemy':isFriendly?'Friendly':'Your')+' ship '+hudShipName(slot)+'">'+
  '<div class="vessel-name"><span class="vessel-id">'+(isEnemy?'◈ ':'◇ ')+hudShipName(slot)+'</span><small>'+(isEnemy?'ENEMY':isFriendly?'ALLY':'YOU')+'</small></div>'+
  '<div class="hud-statusrow hud-position">'+hudIcon('pilot')+'<span class="hud-small">HEX '+ship.q+','+ship.r+' · HDG '+facingNames[ship.d??0]+'</span></div>'+
  hudGroup('CORE',core)+hudGroup('VECTOR / MOVEMENT',movement)+hudGroup('WEAPONS / FIRE ARCS',weapons)+hudGroup('CREW / SURVIVAL',crew)+
  '</article>';
}
function updateHudVessels(){
 const el=$('hudDuel');if(!el||!state||!role)return;
 const self=state.ships[role];if(!self)return;
 const choices=activeSlots(state).filter(slot=>slot!==role&&state.ships[slot]);
 const chosen=choices.includes(inspectedSide)?inspectedSide:
  choices.find(slot=>teamSide(slot)!==teamSide(role)&&!state.ships[slot].dead)||
  choices.find(slot=>!state.ships[slot].dead)||choices[0];
 const controls=choices.length?
  '<div class="hud-ship-picker"><label for="hudShipSelect">SELECT SHIP</label>'+
  '<select id="hudShipSelect" aria-label="Select ship to inspect">'+choices.map(slot=>{
   const friendly=teamSide(slot)===teamSide(role),status=state.ships[slot].dead?' · DESTROYED':'';
   return '<option value="'+slot+'"'+(slot===chosen?' selected':'')+'>'+
    (friendly?'ALLY · ':'ENEMY · ')+hudShipName(slot)+' · '+escapeHtml(pilotNames[slot]||slot.toUpperCase())+status+'</option>';
  }).join('')+'</select></div>':'';
 const friendly=chosen&&teamSide(chosen)===teamSide(role);
 el.innerHTML='<div class="hud-own">'+hudCard(role,self,false)+'</div>'+
  (chosen?'<div class="hud-inspected">'+controls+hudCard(chosen,state.ships[chosen],!friendly,friendly)+'</div>':'');
 const selector=$('hudShipSelect');
 if(selector)selector.onchange=()=>{inspectedSide=selector.value;updateHudVessels()};
}

function render(){if(!state||!role)return;
 if(fireReplay){draw();return}
 if(state.phase==='targeting')$('plan').value=state.movementOrders?.[role]?.plan||'';
 showBattleResult();if(lastTurn&&state.turn!==lastTurn){$('map').style.filter=''}lastTurn=state.turn;$('turn').textContent=state.turn;renderCombatLog($('log'),state.log||[],line=>line.replaceAll('KO-DAN','DECK FIGHTER'));const swarmGuest=isSwarm(state)&&role==='guest';const doubles=state.scenario==='doubles';const enemies=doubles?battleSlots.filter(x=>teamSide(x)!==teamSide(role)&&!state.ships[x].dead):[];const selectedTarget=doubles&&enemies.includes($('targetShip').value)?$('targetShip').value:enemies[0];$('targetShipWrap').hidden=true;if(doubles){$('targetShip').innerHTML=enemies.map(x=>'<option value="'+x+'">'+(x==='host'?'GS-01':x==='host2'?'GS-02':x==='guest'?'DF-01':'DF-02')+'</option>').join('');$('targetShip').value=selectedTarget||'';}const self=swarmGuest?(state.fleet?.[selectedSwarm]||activeFleet(state)[0]?.[1]||state.ships.guest):state.ships[role],enemy=state.ships[doubles?(selectedTarget|| (teamSide(role)==='host'?'guest':'host')):(role==='host'?'guest':'host')],inspect=(!isSwarm(state)&&inspectedSide)?state.ships[inspectedSide]:self;$('swarmControls').hidden=!swarmGuest;$('swarmScenario').textContent=isSwarm(state)?'SWARM: 14 CONTACTS':doubles?'DUEL: 2v2 · FOUR SHIPS':'DUEL: 1v1';if(swarmGuest){const options=activeFleet(state).map(([id])=>id);if(!options.includes(selectedSwarm))selectedSwarm=options[0]||'SW-01';$('swarmShip').innerHTML=options.map(id=>'<option value="'+id+'">'+id+' · '+(state.fleet[id].hp||0)+' HP</option>').join('');$('swarmShip').value=selectedSwarm;$('swarmCount').textContent=options.length+' fighters remaining · '+Object.keys(swarmPlans).length+' vectors stored';}else $('swarmCount').textContent=isSwarm(state)?activeFleet(state).length+' enemies remaining':'';$('arc').disabled=state.phase==='targeting'||teamSide(role)==='guest';
$('deckLaserArcs').hidden=teamSide(role)==='host';
$('deckLaserArcs').style.display=teamSide(role)==='host'?'none':'grid';
for(const k of ['laser','particle','missile'])$(k).disabled=swarmGuest||!!state.submitted[role]||!!state.winner;
$('hostOrder').textContent=(pilotNames.host||'GS-01')+' · '+(state.submitted.host?'SEALED':'PLANNING');$('guestOrder').textContent=(pilotNames.guest||'DF-01')+' · '+(state.submitted.guest?'SEALED':'PLANNING');if(state.phase==='targeting')$('preview').textContent='FINAL HEX '+self.q+','+self.r+' · '+facingNames[self.d];else try{const p=$('plan').value.trim().toUpperCase();const preview=predict(self,p);$('preview').textContent=`END HEX ${preview.q},${preview.r} · ${facingNames[preview.d]}`}catch(e){$('preview').textContent='INVALID VECTOR: '+e.message}$('moveChips').innerHTML=[...$('plan').value.toUpperCase()].map((m,i)=>'<span class="chip">'+(i+1)+': '+({F:'↑ FWD',L:'↖ LEFT',R:'↗ RIGHT'}[m]||'?')+'</span>').join('');const both=allOrdersSubmitted(state),phaseKey=state.turn+':'+state.phase;if(both&&!locked&&!state.winner&&!resolutionError&&autoAttemptTurn!==phaseKey){autoAttemptTurn=phaseKey;setTimeout(()=>resolveTurn(),role==='host'?300:role==='host2'?700:2500)}const other=role==='host'?'guest':'host',otherName=doubles?'OTHER PILOTS':other==='host'?'GUNSTAR':'DECK FIGHTER',ownSubmitted=!!state.submitted[role],otherSubmitted=doubles?activeSlots(state).some(x=>x!==role&&state.submitted[x]):!!state.submitted[other];const pending=activeSlots(state).filter(x=>!state.submitted[x]);$('fleetStatus').hidden=!doubles;if(doubles){$('fleetStatus').innerHTML=battleSlots.map(slot=>{const sh=state.ships[slot],lost=sh.dead,disabled=!lost&&sh.pilot>=6,name=slot==='host'?'GS-01':slot==='host2'?'GS-02':slot==='guest'?'DF-01':'DF-02';return '<div class="fleet-ship '+(lost?'lost':disabled?'disabled':teamSide(slot)!==teamSide(role)?'enemy':'')+'"><span>'+name+' · '+escapeHtml(pilotNames[slot]||slot.toUpperCase())+(slot===role?' · YOU':'')+'</span><span>'+(lost?'DESTROYED':disabled?'PILOT KILLED · SHIP IN PLAY':sh.hp+'/20 HP')+'</span></div>'}).join('');}$('extraOrders').hidden=!doubles;if(doubles)$('extraOrders').textContent='PILOT 2 ORDERS · STAR LEAGUE '+(state.submitted.host2?'SEALED':'PENDING')+' / DECK FIGHTER '+(state.submitted.guest2?'SEALED':'PENDING');const orderMessage=resolutionError?'RESOLUTION FAILED: '+resolutionError+' · OPEN FIREBASE CONSOLE / FIRESTORE RULES':lastOrderError?'ORDER REJECTED: '+lastOrderError:state.winner?`BATTLE COMPLETE: ${state.winner}`:both?(state.phase==='targeting'?'ALL TARGETS LOCKED — resolving weapon fire.':'ALL PILOTS READY — executing movement.'):ownSubmitted?`✓ YOUR ORDERS LOCKED · ⏳ WAITING FOR ${doubles?pending.map(x=>x.toUpperCase()).join(', '):otherName} TO SUBMIT ORDERS`:otherSubmitted?'':(state.phase==='targeting'?'MOVEMENT COMPLETE — ASSIGN TARGETS AND CONFIRM.':'BOTH PILOTS ARE PLANNING — submit your orders when ready.');note(orderMessage);$('submit').textContent=ownSubmitted?'ORDERS LOCKED · WAITING':state.phase==='targeting'?'LOCK WEAPON TARGETS':'COMMIT MOVEMENT';$('submit').setAttribute('aria-label',orderMessage||$('submit').textContent);$('submit').disabled=locked||!!state.winner||state.submitted[role];$('reset').disabled=locked;$('targetShipWrap').hidden=true;renderTargetChoices();renderPhaseGuide();updateHudVessels();if(state.phase==='targeting'&&both&&!resolutionError)openFiringLog();else if(state.phase==='targeting'&&resolutionError)$('fireControlSection').open=true;$('moveSubmit').disabled=$('submit').disabled;$('moveSubmit').textContent=state.submitted[role]?'✓ ORDERS SEALED':'✓ COMMIT MOVEMENT';draw()}
$('moveSubmit').onclick=()=>$('submit').click();
$('submit').onclick=async()=>{
 if(!state||locked||fireReplay||state.submitted[role]||state.winner)return;
 lastOrderError='';locked=true;render();
 try{
  const batch=writeBatch(db),stage=state.phase;
  if(stage==='targeting'){
   const moves=state.movementOrders?.[role]||{};
   const legalTargets={};
   for(const [id,chosen] of Object.entries(targetDraft)){
    const match=/^(laser|particle|missile)([1-3])$/.exec(id);
    if(!match)continue;
    const kind=match[1],i=Number(match[2])-1;
    const allowed=weaponTargets(state,role,kind,i,Number(moves.arc??0),moves).some(x=>x.id===chosen);
    if(chosen!=='none'&&!allowed)throw Error('Invalid target for '+id);
    legalTargets[id]=chosen;
   }
   batch.set(targetOrderRef(state.turn,role),{owner:uid,turn:state.turn,fire:rechargeQueued?'guard':isSwarm(state)&&role==='guest'?'laser':chosenWeapons(),targets:legalTargets});
  }else{
   const plan=$('plan').value.trim().toUpperCase(),swarmGuest=isSwarm(state)&&role==='guest';
   if(swarmGuest){predict(state.fleet[selectedSwarm],plan);swarmPlans[selectedSwarm]=plan;for(const [id,ship] of activeFleet(state))predict(ship,swarmPlans[id]||'')}
   else predict(state.ships[role],plan);
   batch.set(orderRef(state.turn,role),{owner:uid,turn:state.turn,plan:swarmGuest?'':plan,fire:swarmGuest?'laser':rechargeQueued?'guard':chosenWeapons(),arc:Number($('arc').value),portLaserArc:Number($('portLaserArc').value),starboardLaserArc:Number($('starboardLaserArc').value),fleetPlans:swarmGuest?swarmPlans:{},target:''});
  }
  batch.update(battleRef(),{[`submitted.${role}`]:true});
  await batch.commit();lastOrderError='';
 }catch(e){lastOrderError=e?.message||String(e)}finally{locked=false;render()}
};
async function resolveTurn(){if(!state||locked||fireReplay||!allOrdersSubmitted(state))return;locked=true;render();try{
 const turn=state.turn,phase=state.phase,slots=activeSlots(state),docs=await Promise.all(slots.map(slot=>getDoc(phase==='targeting'?targetOrderRef(turn,slot):orderRef(turn,slot))));
 if(docs.some(d=>!d.exists()))throw Error('All '+phase+' documents not yet visible.');
 const incoming=Object.fromEntries(slots.map((slot,i)=>[slot,docs[i].data()]));
 if(new Set(slots.map(slot=>incoming[slot].owner)).size!==slots.length)throw Error('Duplicate pilot identity.');
 await runTransaction(db,async t=>{
  const snap=await t.get(battleRef()),battle=snap.data();
  if(battle.turn!==turn||battle.phase!==phase||!allOrdersSubmitted(battle))return;
  if(phase==='orders'){t.set(battleRef(),apply(battle,incoming,'move'));return}
  if(phase!=='targeting')return;
  const orders=Object.fromEntries(slots.map(slot=>[slot,{...(battle.movementOrders?.[slot]||{}),fire:incoming[slot].fire,targets:incoming[slot].targets||{}}]));
  const next=apply(battle,orders,'fire');delete next.movementOrders;
  t.set(battleRef(),next);
 });
}catch(e){resolutionError=e?.message||String(e);locked=false;render();return}finally{locked=false;render()}}
$('reset').onclick=async()=>{if(!state||locked)return;if(!confirm('End this skirmish and return to the multiplayer lobby?'+(roomOwner?' This will also end the match for your opponent.':'')))return;if(!roomOwner){location.href='./index.html#room='+room;return}locked=true;render();try{await setDoc(battleRef(),{...state,phase:'ended',winner:state.winner||null,endedBy:uid,log:['SKIRMISH ENDED BY HOST · RETURNING TO LOBBY',...(state.log||[])].slice(0,120)});location.href='./index.html#room='+room}catch(e){locked=false;render();note('END SKIRMISH ERROR: '+e.message)}};
$('swarmShip').onchange=()=>{swarmPlans[selectedSwarm]=$('plan').value.trim().toUpperCase();selectedSwarm=$('swarmShip').value;$('plan').value=swarmPlans[selectedSwarm]||'';refreshPreview()};
$('saveSwarmPlan').onclick=()=>{if(!isSwarm(state)||role!=='guest')return;try{predict(state.fleet[selectedSwarm],$('plan').value.trim().toUpperCase());swarmPlans[selectedSwarm]=$('plan').value.trim().toUpperCase();const available=activeFleet(state).map(([id])=>id);selectedSwarm=available[(available.indexOf(selectedSwarm)+1)%available.length];$('plan').value=swarmPlans[selectedSwarm]||'';render()}catch(e){note('VECTOR ERROR: '+e.message)}};
function chosenWeapons(){const names=['laser','particle','missile'].filter(k=>$(k).checked);return names.length?names.join('+'):'none'}
$('recharge').onclick=()=>{if(!state||state.submitted[role])return;if(state.phase==='targeting'&&(state.movementOrders?.[role]?.plan||'').length){note('RECHARGE REQUIRES HOLD POSITION — MOVEMENT WAS ALREADY EXECUTED');return}$('plan').value='';for(const k of ['laser','particle','missile'])$(k).checked=false;rechargeQueued=true;refreshPreview();note('RECHARGE SELECTED — HOLD POSITION AND COMMIT TURN')};
for(const k of ['laser','particle','missile'])$(k).addEventListener('change',()=>{rechargeQueued=false;if(state?.phase==='targeting')renderTargetChoices();if(!['laser','particle','missile'].some(x=>$(x).checked))note('NO WEAPONS SELECTED — SELECT RECHARGE TO RESTORE POWER WHILE HOLDING')});
for(const id of ['arc','portLaserArc','starboardLaserArc'])$(id).addEventListener('change',()=>{draw();updateHudVessels()});$('toggleArcs').onclick=()=>{showTacticalArcs=!showTacticalArcs;$('toggleArcs').textContent=showTacticalArcs?'HIDE ARCS':'SHOW ARCS';draw()};$('zoomIn').onclick=()=>{mapZoom=Math.min(1.8,mapZoom+.15);draw()};$('zoomOut').onclick=()=>{mapZoom=Math.max(.6,mapZoom-.15);draw()};$('center').onclick=()=>{mapZoom=1.45;draw()};$('help').onclick=()=>$('helpDialog').showModal();$('closeHelp').onclick=()=>$('helpDialog').close();
$('map').onclick=e=>{if(!state||isSwarm(state))return;const p=canvasCoordinates($('map'),e.clientX,e.clientY);if(!p)return;const {x,y}=p,R=Math.max(8,Math.min(($('map').width-36)/(Math.sqrt(3)*(NQ+NR/2)),($('map').height-32)/(1.5*NR+.5)))*mapZoom,OX=$('map').width/2-Math.sqrt(3)*(NQ/2+NR/4)*R,OY=$('map').height/2-1.5*(NR-1)/2*R;let best=null,dist=Infinity;for(const side of activeSlots(state)){const sh=state.ships[side];if(sh.dead)continue;const px=OX+R*Math.sqrt(3)*(sh.q+sh.r/2),py=OY+R*1.5*sh.r,d=Math.hypot(x-px,y-py);if(d<dist){dist=d;best=side}}if(dist<R*1.2){inspectedSide=best===role?null:best;render()}};
attachHexInspector({
 canvas:$('map'),dialog:$('hexInspectDialog'),
 geometry:()=>{const c=$('map'),R=Math.max(8,Math.min((c.width-36)/(Math.sqrt(3)*(NQ+NR/2)),(c.height-32)/(1.5*NR+.5)))*mapZoom;
  return {R,ox:c.width/2-Math.sqrt(3)*(NQ/2+NR/4)*R,oy:c.height/2-1.5*(NR-1)/2*R,nq:NQ,nr:NR}},
 battle:()=>state&&!animation&&!fireReplay?state:null,rocksFor
});
function refreshPreview(){if($('plan').value.length)rechargeQueued=false;if(state&&!animation)draw();$('moveChips').innerHTML=[...$('plan').value.toUpperCase()].map((m,i)=>'<span class="chip">'+(i+1)+': '+({F:'↑ FWD',L:'↖ LEFT',R:'↗ RIGHT'}[m]||'?')+'</span>').join('');if(!state||!role)return;const self=isSwarm(state)&&role==='guest'?(state.fleet?.[selectedSwarm]||state.ships.guest):state.ships[role];try{const p=$('plan').value.toUpperCase();const v=predict(self,p);$('preview').textContent='END HEX '+v.q+','+v.r+' · '+facingNames[v.d]+(self.stabilizer?' · HEADING MAY VARY':'')}catch(e){$('preview').textContent='INVALID VECTOR: '+e.message}updateMovementGuidance()}
$('plan').addEventListener('input',refreshPreview);
$('targetShip').addEventListener('change',()=>{if(state)render()});
function closeVectorKeyboard(){if(document.activeElement===$('plan'))$('plan').blur()}
for(const cmd of ['F','L','R'])$('add'+cmd).onclick=()=>{
 if($('add'+cmd).disabled||!state||state.phase!=='orders')return;
 closeVectorKeyboard();
 $('plan').value+=cmd;refreshPreview();
};
$('undoPlan').onclick=()=>{closeVectorKeyboard();$('plan').value=$('plan').value.slice(0,-1);refreshPreview()};
$('clearPlan').onclick=()=>{closeVectorKeyboard();$('plan').value='';refreshPreview()};

$('copyBattleReport').onclick=()=>{const report=normalizeCombatLog(state?.log||[]).join('\n');if(navigator.clipboard?.writeText)navigator.clipboard.writeText(report).then(()=>note('Combat report copied.')).catch(e=>note('Copy failed: '+e.message));else note('Clipboard unavailable in this browser.')};
onAuthStateChanged(auth,async u=>{if(!u){try{await signInAnonymously(auth)}catch(e){note(`AUTH ERROR: ${e.message}`)}return}uid=u.uid;try{await initialize()}catch(e){note(`INIT ERROR: ${e.message}`)}});
