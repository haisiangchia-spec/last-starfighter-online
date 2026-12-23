import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged, connectAuthEmulator } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, onSnapshot, runTransaction, serverTimestamp } from 'https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
const $=id=>document.getElementById(id);
let auth,db,uid=null,room=null,role=null,unsubscribe=null,current=null,launchPreparing=false,launchExpectedSeed=null,launchWatchdog=null;
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomCodePattern=/^[A-HJ-NP-Z2-9]{8}$/;
const inviteUrl=code=>{const url=new URL('./index.html',location.href);url.search='';url.hash='room='+code;return url.toString()};
let pendingInvite=null,shipChoiceRequest=null,shipChoiceBusy=false;
let computerSessions=new Map(),addingComputer=false,computerReadyTask=null,latestComputerSnapshot=null;
const computerNames=['VECTOR','NOVA','ORION','PHANTOM','ECHO','NEBULA','COMET','RAPTOR','SPECTRE','QUASAR','BLAZE','TALON'];
const generateComputerCallsign=()=>computerNames[crypto.getRandomValues(new Uint32Array(1))[0]%computerNames.length]+'-'+String(crypto.getRandomValues(new Uint32Array(1))[0]%100).padStart(2,'0')+' · CPU';
async function computerSession(index=0){
 let session=computerSessions.get(index);
 if(!session){
  const app=initializeApp(firebaseConfig,index===0?'starfighter-ai-pilot':'starfighter-ai-pilot-2');
  const auth=getAuth(app),db=getFirestore(app);
  if(location.hostname==='127.0.0.1'&&new URLSearchParams(location.search).has('emulator')){
   connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});
   connectFirestoreEmulator(db,'127.0.0.1',8080);
  }
  session={auth,db,signInTask:null};computerSessions.set(index,session);
 }
 // Wait for persisted credentials first. Repeated snapshots must never create
 // competing anonymous sign-ins, or the bot slot can become orphaned.
 if(typeof session.auth.authStateReady==='function')await session.auth.authStateReady();
 if(session.auth.currentUser)return {...session,uid:session.auth.currentUser.uid};
 if(!session.signInTask)session.signInTask=signInAnonymously(session.auth).finally(()=>{session.signInTask=null});
 const credential=await session.signInTask;
 return {...session,uid:credential.user.uid};
}

function randomSeed(){const seed=new Uint32Array(1);crypto.getRandomValues(seed);return seed[0]||1}
function freshBattleSeed(previous){let next;do{next=randomSeed()}while(next===previous);return next}
function coinFlip(){const b=new Uint32Array(1);crypto.getRandomValues(b);return (b[0]&1)===0}
function pilotName(){const value=$('pilotName').value.trim().replace(/\s+/g,' ');if(!value||value.length>24)throw Error('Enter your pilot name (1–24 characters) before creating or joining a room.');return value}
const slotName=(r,slot)=>r[slot+'Name']||'UNNAMED PILOT';
const isRoomOwner=r=>!!r&&(r.ownerUid===uid||(!r.ownerUid&&r.hostUid===uid));
function availableSlot(r,side){
 return (side==='host'?['host','host2']:['guest','guest2']).find(slot=>!slotUid(r,slot))||null;
}
function openShipChoice(request,roomData=null){
 if(shipChoiceBusy)return;
 const h=roomData?team(roomData,'host').length:0,g=roomData?team(roomData,'guest').length:0;
 if(h>=2&&g>=2){notice('Room is full (four pilots).');return}
 shipChoiceRequest=request;
 $('shipChoiceTitle').textContent=request.mode==='create'?'CREATE ROOM · CHOOSE SHIP':'JOIN ROOM · CHOOSE SHIP';
 $('shipChoiceHelp').textContent=request.mode==='create'?'Your choice determines the first team in the new room.':'Select an available team; full teams cannot accept new pilots.';
 for(const [side,count,button,label] of [['host',h,'chooseGunstar','gunstarAvailability'],['guest',g,'chooseDeckFighter','deckAvailability']]){
  $(button).disabled=count>=2;$(button).hidden=count>=2;$(label).textContent=count>=2?'FULL · 2 / 2':count+' / 2 PILOTS · AVAILABLE';
 }
 $('shipChoiceError').textContent='';
 $('shipChoiceDialog').showModal();
}
function closeShipChoice(){
 if(shipChoiceBusy)return;
 shipChoiceRequest=null;$('shipChoiceDialog').close();
}
async function selectShip(side){
 if(!shipChoiceRequest||shipChoiceBusy)return;
 const request=shipChoiceRequest;
 shipChoiceBusy=true;
 $('chooseGunstar').disabled=true;$('chooseDeckFighter').disabled=true;$('cancelShipChoice').disabled=true;
 try{
  if(request.mode==='create')await createRoomForSide(side,request.name);
  else await joinRoomOnSide(request.code,side,request.name);
  shipChoiceRequest=null;$('shipChoiceDialog').close();
 }catch(e){
  $('shipChoiceError').textContent=e?.message||String(e);
  notice('SHIP SELECTION: '+(e?.message||String(e)));
  if(request.mode==='join'){
   try{
    const snap=await getDoc(doc(db,'rooms',request.code));
    if(snap.exists()){const r=snap.data();$('chooseGunstar').disabled=team(r,'host').length>=2;$('chooseDeckFighter').disabled=team(r,'guest').length>=2;$('chooseGunstar').hidden=team(r,'host').length>=2;$('chooseDeckFighter').hidden=team(r,'guest').length>=2;
     $('gunstarAvailability').textContent=team(r,'host').length>=2?'FULL · 2 / 2':team(r,'host').length+'/2 PILOTS · AVAILABLE';
     $('deckAvailability').textContent=team(r,'guest').length>=2?'FULL · 2 / 2':team(r,'guest').length+'/2 PILOTS · AVAILABLE'}
   }catch(refreshError){console.warn('Unable to refresh team occupancy',refreshError);
    $('chooseGunstar').disabled=false;$('chooseDeckFighter').disabled=false;$('chooseGunstar').hidden=false;$('chooseDeckFighter').hidden=false}
  }else{$('chooseGunstar').disabled=false;$('chooseDeckFighter').disabled=false;$('chooseGunstar').hidden=false;$('chooseDeckFighter').hidden=false}
 }finally{shipChoiceBusy=false;$('cancelShipChoice').disabled=false}
}

function randomCode(){const b=new Uint8Array(8);crypto.getRandomValues(b);return Array.from(b,n=>alphabet[n%alphabet.length]).join('')}
function notice(msg){$('notice').textContent=msg}
function error(e){console.error(e);notice('ERROR: '+(e?.message||String(e)))}
const slots=['host','guest','host2','guest2'];
const autoReadyPending=new Set();
const slotReady=(r,slot)=>!!r[slot+'Ready'];
const slotUid=(r,slot)=>r[slot==='host'?'hostUid':slot==='guest'?'guestUid':slot+'Uid'];
const sideOf=slot=>slot.startsWith('host')?'STAR LEAGUE · GUNSTAR':'DECK FIGHTER';
const team=(r,side)=>slots.filter(slot=>slot.startsWith(side)&&!!slotUid(r,slot));
const launchBlockers=r=>{const h=team(r,'host'),g=team(r,'guest'),missing=[];if(!h.length||!g.length||h.length!==g.length)missing.push('TEAMS MUST BE EVEN · '+h.length+' vs '+g.length);if(r.scenario==='swarm')missing.push('SWARM IS NOT A MULTIPLAYER MODE');if(h.length===g.length&&h.length>0&&![...h,...g].every(slot=>slotReady(r,slot)))missing.push('CONNECTING PILOTS');return missing};
const balanced=r=>launchBlockers(r).length===0;
function showJoinedPanels(joined){
 $('pilotPanel').hidden=joined;
 $('createPanel').hidden=joined;
 $('joinPanel').hidden=joined;
}
function renderRoster(target,slotsOnTeam,r){
 const root=$(target);
 root.replaceChildren();
 for(const slot of slotsOnTeam){
  const occupied=!!slotUid(r,slot);
  const item=document.createElement('div');
  item.className='pilot-slot'+(occupied?'':' empty')+(occupied&&slotUid(r,slot)===uid?' mine':'');
  const callsign=document.createElement('span');callsign.className='callsign';
  callsign.textContent=occupied?slotName(r,slot)+(slotUid(r,slot)===uid?' · YOU':''):'OPEN SLOT';
  const id=document.createElement('span');id.className='slot-id';
  id.textContent=(slot==='host'||slot==='guest'?'P1':'P2');
  item.append(callsign,id);root.append(item);
 }
}
function show(r){
 current=r;
 const host=team(r,'host'),guest=team(r,'guest'),equal=host.length===guest.length&&host.length>0,blockers=launchBlockers(r),ready=blockers.length===0;
 showJoinedPanels(true);
 $('scenarioSettings').hidden=!isRoomOwner(r);
 $('scenarioChoice').value=r.scenario||'duel';$('lobbyAsteroids').checked=!!r.asteroids;$('battleSeed').value=String(currentSeed(r));
 $('seedStatus').textContent=String(currentSeed(r));
 $('scenarioStatus').textContent=('GUNSTAR DUEL')+(r.asteroids?' · ASTEROIDS':' · CLEAR SPACE');
 $('launch').disabled=!ready;$('launch').textContent=ready?'▶ LAUNCH '+host.length+'v'+guest.length:'WAITING FOR BALANCED TEAMS';$('launch').title=ready?'Teams balanced · launch available':blockers.join(' · ');$('launchHint').textContent=ready?'✓ TEAMS BALANCED · '+host.length+'v'+guest.length+' READY TO LAUNCH':'AUTOMATIC TEAM CHECK · '+blockers.join(' · ');$('launchHint').className=ready?'ok':'wait';
 $('roomPanel').hidden=false;$('roomCode').textContent=room;
 $('inviteUrl').value=inviteUrl(room);
 $('side').textContent=slotName(r,role)+' · '+sideOf(role)+' · '+(role.endsWith('2')?'PILOT 2':'PILOT 1')+(isRoomOwner(r)?' · ROOM CREATOR':'');
 $('hostCount').textContent=host.length+' / 2';$('guestCount').textContent=guest.length+' / 2';
 renderRoster('hostState',['host','host2'],r);renderRoster('guestState',['guest','guest2'],r);
 $('balanceState').textContent=host.length+' vs '+guest.length+(equal?' · BALANCED':' · UNEVEN — LAUNCH BLOCKED');
 $('balanceState').className=equal?'ok':'wait';
 const canAddComputer=isRoomOwner(r)&&!equal&&host.length+guest.length<4&&Math.min(host.length,guest.length)<2;
 $('computerOption').hidden=!canAddComputer;
 $('addComputer').disabled=addingComputer;
 $('sessionState').textContent=launchPreparing?'PREPARING NEW BATTLE · RANDOMIZING FIELD':ready?'LAUNCH AVAILABLE · '+host.length+'v'+guest.length:blockers.join(' · ');
 if(launchPreparing){$('launch').disabled=true;$('launch').textContent='CONNECTING COMBAT PILOTS';}
}
function computerSlots(data){
 return slots.filter(slot=>slotUid(data,slot)&&String(slotName(data,slot)).endsWith(' · CPU'));
}
function ensureComputerReady(code,data){
 if(!isRoomOwner(data)||computerSlots(data).length===0)return Promise.resolve();
 // Coalesce changes received while a bot's Firebase sign-in or Firestore
 // update is in flight. Dropping those snapshots previously left launch stuck.
 latestComputerSnapshot={code,data};
 if(computerReadyTask)return computerReadyTask;
 computerReadyTask=(async()=>{
  while(latestComputerSnapshot){
   const snapshot=latestComputerSnapshot;latestComputerSnapshot=null;
   for(let i=0;i<2;i++){
    const bot=await computerSession(i);
    const slot=computerSlots(snapshot.data).find(x=>slotUid(snapshot.data,x)===bot.uid);
    if(slot&&!slotReady(snapshot.data,slot)){
     await updateDoc(doc(bot.db,'rooms',snapshot.code),{[slot+'Ready']:true});
    }
   }
  }
 })().catch(e=>{
  console.error('Computer synchronization failed',e);
  notice('Computer pilot connection failed: '+(e?.message||String(e))+' · Retry Launch.');
 }).finally(()=>{
  computerReadyTask=null;
  if(latestComputerSnapshot){const pending=latestComputerSnapshot;void ensureComputerReady(pending.code,pending.data)}
 });
 return computerReadyTask;
}

async function addComputer(){
 if(!room||!current||!isRoomOwner(current)||addingComputer)return;
 const h=team(current,'host').length,g=team(current,'guest').length;
 if(h===g||h+g>=4){notice('Computer pilot is only available while teams are uneven.');return}
 addingComputer=true;$('addComputer').disabled=true;
 try{
  let assigned=false,assignedName='';
  for(let i=0;i<2;i++){
   const bot=await computerSession(i),name=generateComputerCallsign(),ref=doc(bot.db,'rooms',room);
   const result=await runTransaction(bot.db,async t=>{
    const snap=await t.get(ref);if(!snap.exists())throw Error('Room no longer exists.');
    const data=snap.data();if(slots.some(x=>slotUid(data,x)===bot.uid))return false;
    const hosts=team(data,'host').length,guests=team(data,'guest').length;
    if(hosts===guests)throw Error('Teams are now balanced. Computer not needed.');
    const side=hosts<guests?'host':'guest',slot=(side==='host'?['host','host2']:['guest','guest2']).find(x=>!slotUid(data,x));
    if(!slot)throw Error('No open slot for a computer pilot.');
    t.update(ref,{[slot==='host'?'hostUid':slot==='guest'?'guestUid':slot+'Uid']:bot.uid,[slot+'Name']:name});
    return true;
   });
   if(result){assigned=true;assignedName=name;break}
  }
  if(!assigned)throw Error('Both computer pilot slots are already occupied.');
  notice('Computer pilot '+assignedName+' assigned. Teams update automatically.');
 }catch(e){error(e)}finally{addingComputer=false;if(current)show(current)}
}
function subscribe(code){unsubscribe?.();room=code;unsubscribe=onSnapshot(doc(db,'rooms',room),snap=>{
 if(!snap.exists()){notice('Room no longer exists.');return}
 const data=snap.data();role=slots.find(slot=>slotUid(data,slot)===uid);
 if(!role){notice('You are not a member of this room.');return}
 show(data);
 // Use only server-confirmed room state to enter battle. Local optimistic
 // snapshots can show all Ready flags before Firebase accepts the writes.
 const confirmed=!snap.metadata?.hasPendingWrites&&!snap.metadata?.fromCache;
 if(launchPreparing&&confirmed&&balanced(data)&&launchExpectedSeed!==null&&currentSeed(data)===launchExpectedSeed){
  launchPreparing=false;launchExpectedSeed=null;
  if(launchWatchdog!==null){clearTimeout(launchWatchdog);launchWatchdog=null}
  location.href='./online-battle.html?ui=compact-battle-actions-v1#room='+room;
  return;
 }
 if(!launchPreparing)notice('Connected to room '+room+'. Lobby updates are live.');
 // The room owner also keeps the AI account eligible for launch after seed changes.
 ensureComputerReady(code,data);
 // Existing Firestore rules require ready flags; satisfy them invisibly on behalf
 // of each connected pilot. This is NOT a manual readiness step.
 if(!slotReady(data,role)){
  const key=code+':'+role;
  if(!autoReadyPending.has(key)){
   autoReadyPending.add(key);
   updateDoc(doc(db,'rooms',code),{[role+'Ready']:true})
    .catch(err=>notice('Connecting pilot to battle: '+(err?.message||String(err))))
    .finally(()=>autoReadyPending.delete(key));
  }
 }
},error)}
async function createRoom(){
 if(!uid||shipChoiceRequest)return;
 let name;try{name=pilotName()}catch(e){notice(e.message);return}
 openShipChoice({mode:'create',name});
}
async function createRoomForSide(side,name){
 if(!['host','guest'].includes(side))throw Error('Choose a valid ship.');
 $('create').disabled=true;
 try{
  let code=null;
  for(let i=0;i<8;i++){const candidate=randomCode();if(!(await getDoc(doc(db,'rooms',candidate))).exists()){code=candidate;break}}
  if(!code)throw Error('Unable to generate a unique room code.');
  const data={ownerUid:uid,hostUid:side==='host'?uid:null,guestUid:side==='guest'?uid:null,host2Uid:null,guest2Uid:null,hostName:side==='host'?name:null,guestName:side==='guest'?name:null,host2Name:null,guest2Name:null,hostReady:false,guestReady:false,host2Ready:false,guest2Ready:false,createdAt:serverTimestamp(),scenario:'duel',asteroids:true,seed:randomSeed()};
  await setDoc(doc(db,'rooms',code),data);
  localStorage.setItem('starfighterPilotName',name);
  subscribe(code);history.replaceState(null,'','#room='+code);
 }finally{$('create').disabled=false}
}
async function joinRoom(code){
 if(!uid||shipChoiceRequest)return;
 code=code.toUpperCase().trim();
 if(!roomCodePattern.test(code)){notice('Enter a valid 8-character room code.');return}
 try{
  const ref=doc(db,'rooms',code),snap=await getDoc(ref);
  if(!snap.exists()){notice('Room not found.');return}
  const r=snap.data();
  if(slots.some(slot=>slotUid(r,slot)===uid)){subscribe(code);history.replaceState(null,'','#room='+code);return}
  let name;try{name=pilotName()}catch(e){
   pendingInvite=code;$('codeInput').value=code;
   $('joinHint').textContent='Invitation ready — enter a callsign above, then choose your ship.';
   notice('Invite '+code+' loaded. Enter a callsign to join.');$('pilotName').focus();return
  }
  openShipChoice({mode:'join',code,name},r);
 }catch(e){error(e)}
}
async function joinRoomOnSide(code,side,name){
 if(!['host','guest'].includes(side))throw Error('Choose a valid ship.');
 const ref=doc(db,'rooms',code);
 await runTransaction(db,async tx=>{
  const current=await tx.get(ref);if(!current.exists())throw Error('Room no longer exists.');
  const data=current.data();
  if(slots.some(slot=>slotUid(data,slot)===uid))return;
  const available=availableSlot(data,side);
  if(!available)throw Error((side==='host'?'Gunstar':'Deck Fighter')+' team is full. Choose the other team.');
  const field=available==='host'?'hostUid':available==='guest'?'guestUid':available+'Uid';
  tx.update(ref,{[field]:uid,[available+'Name']:name});
 });
 localStorage.setItem('starfighterPilotName',name);
 pendingInvite=null;subscribe(code);history.replaceState(null,'','#room='+code);
}

const currentSeed=r=>Number.isInteger(r?.seed)&&r.seed>=1&&r.seed<=4294967295?r.seed:1984;
async function saveScenario(){
 if(!isRoomOwner(current)||!room||!current)return;
 const button=$('saveScenario');button.disabled=true;
 try{
  const asteroid=$('lobbyAsteroids').checked,scenario='duel',seed=Number($('battleSeed').value);
  if(!Number.isSafeInteger(seed)||seed<1||seed>4294967295)throw Error('Seed must be a whole number between 1 and 4294967295.');
  await updateDoc(doc(db,'rooms',room),{scenario,asteroids:asteroid,seed,hostReady:false,guestReady:false,host2Ready:false,guest2Ready:false});
  notice('SAVED: '+(asteroid?'ASTEROID FIELD ENABLED':'CLEAR SPACE')+' · SEED '+seed+'. Teams are checked automatically.');
 }catch(e){error(e);$('lobbyAsteroids').checked=!!current.asteroids;$('battleSeed').value=String(currentSeed(current))}
 finally{button.disabled=false}
}
$('saveScenario').onclick=saveScenario;
$('lobbyAsteroids').addEventListener('change',saveScenario);
$('scenarioChoice').addEventListener('change',saveScenario);

$('pilotName').value=localStorage.getItem('starfighterPilotName')||'';
$('create').onclick=createRoom;$('join').onclick=()=>joinRoom($('codeInput').value);$('addComputer').onclick=addComputer;
$('chooseGunstar').onclick=()=>selectShip('host');$('chooseDeckFighter').onclick=()=>selectShip('guest');$('cancelShipChoice').onclick=closeShipChoice;
$('shipChoiceDialog').addEventListener('cancel',e=>{if(shipChoiceBusy){e.preventDefault();return}shipChoiceRequest=null});
$('pilotName').addEventListener('keydown',e=>{if(e.key==='Enter'&&pendingInvite){e.preventDefault();joinRoom(pendingInvite)}});
$('codeInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();joinRoom($('codeInput').value)}});
$('launch').onclick=async()=>{
 if(launchPreparing||!current||!balanced(current)){if(!launchPreparing)notice('Launch blocked: '+(current?launchBlockers(current).join(' · '):'ROOM NOT LOADED'));return}
 // Only the room creator may change the shared seed. The legacy Firestore rules
 // require clearing the internal ready bits on mission-setting changes; pilots
 // re-arm automatically in the live room listener (no manual Ready control).
 if(!isRoomOwner(current)){location.href='./online-battle.html?ui=compact-battle-actions-v1#room='+room;return}
 launchPreparing=true;$('launch').disabled=true;$('launch').textContent='GENERATING NEW BATTLE';
 try{
  const seed=freshBattleSeed(currentSeed(current));
  launchExpectedSeed=seed;
  // Start the recovery guard BEFORE the network write: offline Firestore writes
  // may stay pending without rejecting and previously left the launch locked.
  launchWatchdog=setTimeout(()=>{
   if(!launchPreparing)return;
   launchPreparing=false;launchExpectedSeed=null;launchWatchdog=null;
   notice('Battle could not launch: a pilot did not connect. Check the CPU roster and retry Launch.');
   if(current)show(current);
  },15000);
  await updateDoc(doc(db,'rooms',room),{seed,hostReady:false,guestReady:false,host2Ready:false,guest2Ready:false});
  if(launchPreparing)notice('NEW BATTLE SEED '+seed+' · connecting all pilots.');
  // Live roster listener navigates only once all joined pilots have auto-armed.
  }catch(e){launchPreparing=false;launchExpectedSeed=null;if(launchWatchdog!==null){clearTimeout(launchWatchdog);launchWatchdog=null}error(e);if(current)show(current)}
};
$('copy').onclick=async()=>{if(!room)return;const url=inviteUrl(room);$('inviteUrl').value=url;try{await navigator.clipboard.writeText(url);notice('Invitation link copied — paste it into WhatsApp or email.')}catch{ $('inviteUrl').focus();$('inviteUrl').select();try{document.execCommand('copy');notice('Invitation link selected/copied. Paste into WhatsApp or email.')}catch{notice('Select the invitation URL and copy it to share.')} }};
$('leave').onclick=()=>{unsubscribe?.();unsubscribe=null;if(launchWatchdog!==null){clearTimeout(launchWatchdog);launchWatchdog=null}launchPreparing=false;launchExpectedSeed=null;room=null;role=null;current=null;$('roomPanel').hidden=true;showJoinedPanels(false);history.replaceState(null,'',location.pathname);notice('Left room view. Your room membership remains reserved so you can reconnect using the same browser.')} ;
if(!firebaseConfig.apiKey||firebaseConfig.apiKey==='REPLACE_ME'||firebaseConfig.projectId==='REPLACE_ME'){$('authStatus').textContent='Firebase configuration required';$('setupHint').hidden=false;notice('Follow SETUP.md to configure the Firebase project.')}else{try{const app=initializeApp(firebaseConfig);auth=getAuth(app);db=getFirestore(app);if(location.hostname==='127.0.0.1'&&new URLSearchParams(location.search).has('emulator')){connectAuthEmulator(auth,'http://127.0.0.1:9099',{disableWarnings:true});connectFirestoreEmulator(db,'127.0.0.1',8080)}onAuthStateChanged(auth,async user=>{if(!user){try{await signInAnonymously(auth)}catch(e){error(e)}return}uid=user.uid;$('authStatus').textContent='CONNECTED · ANONYMOUS PILOT';$('create').disabled=false;$('join').disabled=false;const match=location.hash.match(/(?:^#|[&#])room=([A-HJ-NP-Z2-9]{8})(?:$|&)/i);if(match){const code=match[1].toUpperCase();$('codeInput').value=code;pendingInvite=code;$('joinHint').textContent='Invitation received · '+code+' · join with your callsign.';if(!room)await joinRoom(code)}});}catch(e){error(e)}}
