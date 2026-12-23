// Run: node --test tests/combat.test.cjs
// Loads the actual production combat engine, excluding Firebase/browser wiring.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
const start=source.indexOf('const dirs=');
const end=source.indexOf('let visualEffects=null');
assert.ok(start>=0&&end>start,'Combat engine source boundaries changed');
const engine=source.slice(start,end);
const sandbox={structuredClone,console};
vm.createContext(sandbox);
vm.runInContext(engine+'\nthis.combat={initial,initialDoubles,initialSwarm,apply,applyDoubles,asteroidCollision,missileBlast,rocksFor,damageShip,roll,damageRows,crewThreshold,crewInjuryCheck,recoverCrewOnline,hexLine,firingBlocked,facingToTarget,weaponTargets,declaredTarget,prepareTemporaryOnline,endTurnDamageOnline,predict,moveLimit,turnLimit,fireControlCrewReason,usableWeaponKinds,weaponTargets,availableAsteroidTargets,parseAsteroidTarget,generateAsteroidField};',sandbox,{filename:'online-battle.js'});
const c=sandbox.combat;
const orders=(host={plan:'',fire:'none'},guest={plan:'',fire:'none'})=>({host,guest});
function scenario(){const s=c.initial(false);s.log=[];return s}
test('damage matrix is six by six and matches printed FASA rows',()=>{
 assert.equal(c.damageRows.length,6);
 assert.ok(c.damageRows.every(row=>row.length===6));
 assert.equal(c.damageRows[5][5],'D');
 assert.equal(c.damageRows[1][0],'F2,W');
});
test('missile and particle modifiers use different damage tables',()=>{
 const a=scenario().ships.host,b=scenario().ships.host;
 const la=[],pa=[];
 c.damageShip(a,'missile',12,'host',la);
 c.damageShip(b,'particle',12,'host',pa);
 assert.match(la[0],/TABLE [1-6]/);
 assert.match(pa[0],/TABLE [1-6]/);
 const table=kind=>Math.max(1,Math.min(6,c.roll(12*1009+19)+(kind==='particle'?1:-1)));
 assert.equal(Number(la[0].match(/TABLE (\d)/)[1]),table('missile'));
 assert.equal(Number(pa[0].match(/TABLE (\d)/)[1]),table('particle'));
});
test('simultaneous lethal hull failures end in a draw',()=>{
 const s=scenario();s.ships.host.hull=20;s.ships.guest.hull=20;s.ships.host.dead=true;s.ships.guest.dead=true;
 const result=c.apply(s,orders());
 assert.equal(result.winner,'DRAW');
 assert.equal(result.phase,'finished');
});
test('stationary no-fire turn does not consume power',()=>{
 const s=scenario(),next=c.apply(s,orders());
 assert.equal(next.ships.host.power,20);
 assert.equal(next.ships.guest.power,20);
});
test('explicit recharge restores up to power cap',()=>{
 const s=scenario();s.ships.host.power=18;
 const next=c.apply(s,orders({plan:'',fire:'guard'}));
 assert.equal(next.ships.host.power,20);
});
test('missile blast is eligible to hit friendly ship within one hex',()=>{
 const s=scenario();
 s.ships.host={...s.ships.host,q:8,r:6,d:0};
 s.ships.guest={...s.ships.guest,q:9,r:6,d:3};
 let confirmed=null;
 for(let turn=1;turn<=120;turn++){
  s.turn=turn;
  const next=c.apply(s,orders({plan:'',fire:'missile'},{plan:'',fire:'none'}));
  if(next.lastVolley.shots.some(x=>x.side==='host'&&x.kind==='missile'&&x.hit)){confirmed=next;break}
 }
 assert.ok(confirmed,'Expected at least one confirmed missile hit within 120 deterministic turns');
 const blasts=confirmed.log.filter(x=>x.includes('MISSILE BLAST'));
 assert.equal(blasts.length,2,'Both adjacent ships must receive missile blast damage');
 assert.ok(blasts.some(x=>x.includes('STAR LEAGUE')));
 assert.ok(blasts.some(x=>x.includes('KO-DAN')));
});
test('crew injury thresholds match original',()=>{
 assert.equal(c.crewThreshold(2),0);
 assert.equal(c.crewThreshold(3),8);
 assert.equal(c.crewThreshold(4),10);
 assert.equal(c.crewThreshold(5),12);
});
test('unconscious pilot cannot move under submitted orders',()=>{
 const s=scenario();s.ships.host.unconsciousPilot=1;
 const next=c.apply(s,orders({plan:'FFF',fire:'none'}));
 assert.equal(next.ships.host.q,s.ships.host.q);
 assert.equal(next.ships.host.r,s.ships.host.r);
});
test('asteroid between ships blocks line of sight',()=>{
 const a={q:2,r:6},b={q:6,r:6};
 assert.equal(c.firingBlocked(a,b,new Set(['4,6'])),true);
 assert.equal(c.firingBlocked(a,b,new Set()),false);
});
test('same seed and orders resolve identically',()=>{
 const s=scenario(),o=orders({plan:'FF',fire:'laser'},{plan:'FF',fire:'laser'});
 assert.deepEqual(JSON.parse(JSON.stringify(c.apply(s,o))),JSON.parse(JSON.stringify(c.apply(s,o))));
});

test('two simultaneous hits resolve independently even when a ship is destroyed',()=>{
 const s=scenario();
 s.ships.host={...s.ships.host,q:8,r:6,d:0,hull:19};
 s.ships.guest={...s.ships.guest,q:9,r:6,d:3,hull:19};
 let resolved=null;
 for(let turn=1;turn<=120;turn++){
  s.turn=turn;
  const next=c.apply(s,orders({plan:'',fire:'laser'},{plan:'',fire:'laser'}));
  if(next.lastVolley.shots.some(x=>x.side==='host'&&x.hit)&&next.lastVolley.shots.some(x=>x.side==='guest'&&x.hit)){resolved=next;break}
 }
 assert.ok(resolved,'Expected a turn where both sides land laser hits');
 // A hit can damage engines, power, or crew instead of hull. Both
 // volleys must still resolve even if one ship suffers fatal damage.
 assert.ok(resolved.log.some(x=>x.includes('STAR LEAGUE DAMAGE')));
 assert.ok(resolved.log.some(x=>x.includes('KO-DAN DAMAGE')));
 assert.ok(resolved.lastVolley.shots.some(x=>x.side==='host'&&x.hit));
 assert.ok(resolved.lastVolley.shots.some(x=>x.side==='guest'&&x.hit));
});
test('newly injured crew misses the following turn and then receives recovery checks',()=>{
 const s=scenario();s.ships.host.pilot=4;s.ships.host.unconsciousPilot=2;
 const next=c.apply(s,orders());
 assert.equal(next.ships.host.unconsciousPilot,1);
 const following=c.apply(next,orders());
 assert.ok([0,1].includes(following.ships.host.unconsciousPilot));
});
test('damage rolls remain independent for multiple hits on same ship',()=>{
 const s=scenario();
 s.ships.host={...s.ships.host,q:8,r:6,d:0};
 s.ships.guest={...s.ships.guest,q:9,r:6,d:3};
 let found=null;
 for(let turn=1;turn<=120;turn++){
  s.turn=turn;
  const next=c.apply(s,orders({plan:'',fire:'laser'},{plan:'',fire:'none'}));
  if(next.lastVolley.shots.filter(x=>x.side==='host'&&x.hit).length===2){found=next;break}
 }
 assert.ok(found,'Expected a turn where both Gunstar lasers hit');
 const damage=found.log.filter(x=>x.includes('KO-DAN DAMAGE'));
 assert.equal(damage.length,2);
 const seed=found.turn-1;
 for(let i=0;i<2;i++){
  const rollSeed=seed*10000+5000+i*37+1;
  assert.ok(damage[i].includes('RED '+c.roll(rollSeed*1009+47)),'Each hit uses its own red die seed');
 }
});

test('finished matches are not silently reset without a new shared seed',()=>{
 const init=source.slice(source.indexOf('async function initialize()'),source.indexOf('let lastTurn='));
 assert.match(init,/\['ended','finished'\]\.includes\(snap\.data\(\)\.phase\)&&snap\.data\(\)\.seed!==r\.seed/);
 assert.match(init,/if\(incoming\.phase==='ended'\)/);
});
test('guest redirects to lobby on host-ended snapshot regardless of cached ready flags',()=>{
 const init=source.slice(source.indexOf('async function initialize()'),source.indexOf('let lastTurn='));
 assert.match(init,/if\(incoming\.phase==='ended'\)\{location\.replace\('\.\/index\.html#room='\+room\);return\}/);
 assert.doesNotMatch(init,/Waiting for host to initialize rematch/);
});
test('constant speed orders require the exact permitted movement length',()=>{
 const ship=scenario().ships.host;
 ship.constant=3;
 const next=c.apply({...scenario(),ships:{...scenario().ships,host:ship}},orders({plan:'F',fire:'none'}));
 assert.equal(next.ships.host.q,ship.q);
 assert.ok(next.log.some(x=>x.includes('INVALID VECTOR')));
});

test('damage reports include system changes and printed table result',()=>{
 const ship=scenario().ships.host,events=[];
 c.damageShip(ship,'laser',23,'host',events);
 assert.ok(events.some(x=>x.includes('DAMAGE')&&x.includes('TABLE')));
 assert.ok(events.some(x=>x.includes('GS-01 DAMAGE RESULT:')));
});
test('ship status icons retain every important movement weapon and crew system',()=>{
 const hud=source.slice(source.indexOf('function hudCrewStatus('),source.indexOf('function render()'));
 for(const label of ['HULL','ENGINE','STEERING','SPEED','STABILIZER','LASERS','PARTICLE','PHOTON','FIRE ARCS','CHANNELS','TARGET','PILOT','GUNNER','LIFE SUPPORT','NEXT TURN','ASTEROIDS','FIRE STATUS']){
  assert.ok(hud.includes(label),'Missing HUD icon '+label);
 }
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.doesNotMatch(html,/id="detailedSystemsSection"/);
 assert.match(html,/id="shipStatusSection"/);
});

test('original damage narration reports fuselage and engine effects',()=>{
 const ship=scenario().ships.host,events=[];
 c.damageShip(ship,'laser',23,'host',events);
 const result=events.find(x=>x.includes('GS-01 DAMAGE RESULT:'));
 assert.ok(result);
 if(ship.hull>0)assert.ok(events.some(x=>x.includes('GS-01 FUSELAGE +')));
 if(ship.engine>0)assert.ok(events.some(x=>x.includes('GS-01 ENGINE +')));
});
test('original combat log effect labels are retained',()=>{
 for(const label of ['FUSELAGE +','ENGINE +','TARGETING COMPUTER DAMAGED','STEERING RESTRICTION pending','STABILIZER DAMAGED','HALF SPEED restriction pending','NO SPEED CHANGE restriction pending','CREW HIT:','LIFE SUPPORT DAMAGED','WEAPON DESTROYED:','EXPLODES / REMOVED FROM ACTIVE PLAY']){
  assert.ok(source.includes(label),'Missing original combat narration: '+label);
 }
});

test('sealed orders show a clear opponent-specific waiting indicator',()=>{
 const render=source.slice(source.indexOf('function render()'),source.indexOf("$('submit').onclick"));
 assert.ok(render.includes('WAITING FOR ${doubles?pending.map(x=>x.toUpperCase()).join(\', \'):otherName} TO SUBMIT ORDERS'));
 assert.ok(!render.includes('HAS LOCKED ORDERS · YOUR ORDERS STILL PENDING'));
 assert.ok(render.includes('ALL PILOTS READY — executing movement.'));
 assert.ok(render.includes('ALL TARGETS LOCKED — resolving weapon fire.'))
 assert.ok(render.includes("state.submitted[role]"));
 assert.ok(render.includes("state.submitted[other]"));
});

test('destroyed duel ships are skipped by the tactical map renderer',()=>{
 const draw=source.slice(source.indexOf('function draw('),source.indexOf('function animateTurn('));
 assert.match(draw,/const sh=state\.ships\[side\];if\(sh\.dead\)continue/);
});
test('victory defeat and draw banner is driven by synchronized winner state',()=>{
 assert.match(source,/function showBattleResult\(\)/);
 assert.match(source,/state\.phase==='finished'\|\|!!state\.winner/);
 assert.match(source,/VICTORY · /);
 assert.match(source,/DEFEAT · /);
 assert.match(source,/BATTLE ENDED IN A DRAW/);
 assert.match(source,/function render\(\)\{if\(!state\|\|!role\)return;/);
 assert.match(source,/showBattleResult\(\)/);
});

test('2v2 initializes four independently positioned ships and sealed slots',()=>{
 const s=c.initialDoubles(true);
 assert.deepEqual(Object.keys(s.ships).sort(),['guest','guest2','host','host2']);
 assert.deepEqual(Object.keys(s.submitted).sort(),['guest','guest2','host','host2']);
 assert.notEqual(s.ships.host.r,s.ships.host2.r);
 assert.notEqual(s.ships.guest.r,s.ships.guest2.r);
 assert.ok(s.asteroids.length>0);
});
test('2v2 movement orders apply independently to all four ships',()=>{
 const s=c.initialDoubles(false),o={};
 for(const slot of Object.keys(s.ships))o[slot]={plan:'',fire:'none',target:''};
 o.host2.plan='F';o.guest2.plan='F';
 const next=c.apply(s,o);
 assert.equal(next.ships.host.q,s.ships.host.q);
 assert.equal(next.ships.host2.q,s.ships.host2.q+1);
 assert.equal(next.ships.guest2.q,s.ships.guest2.q-1);
 assert.equal(next.turn,2);
 assert.deepEqual(Object.values(next.submitted),[false,false,false,false]);
});
test('2v2 winner requires elimination of both enemy fighters',()=>{
 const s=c.initialDoubles(false),o={};
 for(const slot of Object.keys(s.ships))o[slot]={plan:'',fire:'none',target:''};
 s.ships.guest.dead=true;s.ships.guest2.dead=false;
 assert.equal(c.apply(s,o).winner,null);
 s.ships.guest2.dead=true;
 assert.equal(c.apply(s,o).winner,'STAR LEAGUE');
});
test('2v2 combat uses explicit enemy target',()=>{
 const s=c.initialDoubles(false),o={};
 for(const slot of Object.keys(s.ships))o[slot]={plan:'',fire:'none',target:''};
 s.ships.host.q=8;s.ships.host.r=4;s.ships.host.d=0;
 s.ships.guest.q=9;s.ships.guest.r=4;
 s.ships.guest2.q=9;s.ships.guest2.r=5;
 o.host={plan:'',fire:'laser',arc:0,target:'guest2'};
 let fired=false;
 for(let turn=1;turn<=100;turn++){s.turn=turn;const next=c.apply(s,o);if(next.lastVolley.shots.some(x=>x.side==='host')){fired=true;assert.ok(next.log.some(x=>x.includes('HOST LASER → GUEST2')));break}}
 assert.ok(fired);
});

test('2v2 awards victory when both opposing pilots are killed',()=>{
 const battle=c.initialDoubles(false),orders={};
 for(const slot of Object.keys(battle.ships))orders[slot]={plan:'',fire:'none',target:''};
 battle.ships.guest.pilot=6;battle.ships.guest2.pilot=6;
 const next=c.apply(battle,orders);
 assert.equal(next.winner,'STAR LEAGUE');
 assert.equal(next.phase,'finished');
 assert.equal(next.ships.guest.dead,false);
 assert.equal(next.ships.guest2.dead,false);
});
test('2v2 defeat counts a destroyed ship and a killed pilot as elimination',()=>{
 const battle=c.initialDoubles(false),orders={};
 for(const slot of Object.keys(battle.ships))orders[slot]={plan:'',fire:'none',target:''};
 battle.ships.guest.dead=true;battle.ships.guest2.pilot=6;
 assert.equal(c.apply(battle,orders).winner,'STAR LEAGUE');
 battle.ships.guest2.dead=true;
 assert.equal(c.apply(battle,orders).winner,'STAR LEAGUE');
});
test('2v2 simultaneous destruction of both fleets produces draw',()=>{
 const battle=c.initialDoubles(false),orders={};
 for(const slot of Object.keys(battle.ships))orders[slot]={plan:'',fire:'none',target:''};
 for(const slot of Object.keys(battle.ships))battle.ships[slot].dead=true;
 const next=c.apply(battle,orders);
 assert.equal(next.winner,'DRAW');
 assert.equal(next.phase,'finished');
});

test('sealed order IDs are scoped to a unique match for rematches',()=>{
 assert.match(source,/const orderRef=\(turn,side,matchId=state\?\.matchId\)/);
 assert.match(source,/matchId:crypto\.randomUUID\(\)/);
});
test('2v2 shows four fleet statuses and does not end when only one ship is lost',()=>{
 assert.match(source,/fleetStatus/);
 assert.match(source,/const defeated=side=>battleSlots\.filter\(x=>teamSide\(x\)===side\)\.every\(x=>out\.ships\[x\]\.dead\|\|out\.ships\[x\]\.pilot>=6\)/);
});

test('asteroid check is identical for first pilots in 1v1 and 2v2',()=>{
 const a=c.initial(true),b=c.initialDoubles(true),orders1={host:{plan:'FFFF',fire:'none'},guest:{plan:'',fire:'none'}};
 const orders2={host:orders1.host,guest:orders1.guest,host2:{plan:'',fire:'none'},guest2:{plan:'',fire:'none'}};
 a.ships.host.q=5;a.ships.host.r=3;a.ships.host.d=0;
 b.ships.host.q=5;b.ships.host.r=3;b.ships.host.d=0;
 const x=c.apply(a,orders1),y=c.apply(b,orders2);
 assert.equal(x.ships.host.asteroidChecks,y.ships.host.asteroidChecks);
 assert.equal(x.ships.host.asteroidImpacts||0,y.ships.host.asteroidImpacts||0);
});
test('asteroid collision checks are performed once per entered rock hex and logged',()=>{
 const rocks=c.rocksFor(c.initial(true)),[q,r]=[...rocks][0].split(',').map(Number);
 const ship={...c.initial(false).ships.host,q,r},events=[];
 c.asteroidCollision(ship,rocks,1,'host',0,4,events);
 assert.equal(ship.asteroidChecks,1);
 assert.match(events[0],new RegExp('ASTEROID HEX '+q+','+r+': 2D6 .* VS 6'));
});
test('asteroid-free hex never triggers collision check',()=>{
 const ship={...c.initial(false).ships.host,q:0,r:0},events=[];
 assert.equal(c.asteroidCollision(ship,c.rocksFor(c.initial(true)),1,'host',0,3,events),false);
 assert.equal(events.length,0);
 assert.equal(ship.asteroidChecks,undefined);
});
test('missile splash hits every adjacent ship including friendlies in 2v2',()=>{
 const s=c.initialDoubles(false);
 s.ships.guest.q=8;s.ships.guest.r=6;
 s.ships.guest2.q=8;s.ships.guest2.r=7;
 s.ships.host.q=9;s.ships.host.r=6;
 s.ships.host2.q=3;s.ships.host2.r=3;
 const hits={host:[],guest:[],host2:[],guest2:[]},events=[];
 c.missileBlast(s,c.rocksFor(s),s.ships.guest,hits,events,'host2');
 assert.equal(hits.guest.length,1);
 assert.equal(hits.guest2.length,1);
 assert.equal(hits.host.length,1);
 assert.equal(hits.host2.length,0);
});
test('missile hitting an asteroid hex destroys rock and restricts blast to occupants',()=>{
 const s=c.initialDoubles(true);
 const [q,r]=s.asteroids[0].split(',').map(Number);
 s.ships.guest.q=q;s.ships.guest.r=r;
 s.ships.guest2.q=q;s.ships.guest2.r=r+1;
 s.ships.host.q=q;s.ships.host.r=r;
 const hits={host:[],guest:[],host2:[],guest2:[]},events=[],rocks=c.rocksFor(s);
 c.missileBlast(s,rocks,s.ships.guest,hits,events,'host2');
 assert.equal(hits.host.length,1);
 assert.equal(hits.guest.length,1);
 assert.equal(hits.guest2.length,0);
 assert.equal(rocks.has(q+','+r),false);
 assert.ok(!s.asteroids.some(p=>p===q+','+r));
 assert.match(events.join(' '),/ASTEROID DESTROYED/);
});
test('line-of-sight blocking applies in 2v2 as in 1v1',()=>{
 const rocks=c.rocksFor(c.initial(true));
 const [q,r]=[...rocks][0].split(',').map(Number);
 const a={q:q-2,r},b={q:q+2,r};
 assert.ok(c.hexLine(a,b).some(([x,y])=>rocks.has(x+','+y)));
 assert.equal(c.firingBlocked(a,b,rocks),true);
 assert.equal(c.firingBlocked(a,b,new Set()),false);
});

test('asteroid positions serialize to Firestore-safe primitives, never nested arrays',()=>{
 for(const scenario of [c.initial(true),c.initialDoubles(true)]){
  assert.ok(scenario.asteroids.length>0);
  assert.ok(scenario.asteroids.every(x=>typeof x==='string'&&/^[0-9]+,[0-9]+$/.test(x)));
  assert.ok(!scenario.asteroids.some(Array.isArray));
  assert.equal(c.rocksFor(scenario).size,scenario.asteroids.length);
 }
});

test('Firestore rules accept the same match-scoped order IDs generated by the client',()=>{
 const rules=fs.readFileSync(path.join(__dirname,'../firestore.rules'),'utf8');
 assert.match(rules,/function idFor\(slot\) \{ return battle\(\)\.matchId/);
 assert.match(rules,/orderId == idFor\(side\(\)\)/);
 assert.match(rules,/orderId == idFor\(side\(\)\) \+ '_target'/);
 assert.match(rules,/request\.resource\.data\.phase in \['targeting','finished'\]/);
 assert.match(source,/\x60\$\{matchId\|\|'legacy'\}_\$\{turn\}_\$\{side\}\x60/);
});
test('both players render the same server-provided asteroid coordinates',()=>{
 assert.match(source,/const rocksFor=s=>new Set/);
 assert.doesNotMatch(source,/ctx\.fillText\(q\+'\,'\+r/);
 assert.match(source,/for\(const asteroid of \(state\.asteroids\|\|\[\]\)\)/);
});

test('online asteroid generation uses seeded 2-large plus 10-20-small layout',()=>{
 const a=c.initial(true,1984),b=c.initialDoubles(true,1984);
 const layout=c.generateAsteroidField(1984,[{q:2,r:6},{q:16,r:6}]);
 const small=layout.counters.filter(x=>x.type==='small').length;
 assert.equal(layout.counters.filter(x=>x.type==='large').length,2);
 assert.ok(small>=10&&small<=20);
 assert.equal(a.asteroids.length,14+small);
 assert.deepEqual(a.asteroids,layout.hexes);
 assert.deepEqual(b.asteroids,c.generateAsteroidField(1984,Object.values(b.ships)).hexes);
});
test('1v1 and 2v2 generate individually safe, Firestore-serializable seeded asteroid layouts',()=>{
 for(const seed of [1,42,1984,2026,4294967295]){
  const a=c.initial(true,seed),b=c.initialDoubles(true,seed);
  assert.equal(a.seed,seed);assert.equal(b.seed,seed);
  assert.deepEqual(a.asteroids,c.initial(true,seed).asteroids);
  assert.deepEqual(b.asteroids,c.initialDoubles(true,seed).asteroids);
  for(const battle of [a,b]){
   assert.ok(battle.asteroids.every(x=>typeof x==='string'));
   assert.ok(battle.asteroids.length>=24&&battle.asteroids.length<=34);
   for(const rock of battle.asteroids){
    const [q,r]=rock.split(',').map(Number);
    for(const ship of Object.values(battle.ships))
     assert.ok(Math.max(Math.abs(q-ship.q),Math.abs(r-ship.r),Math.abs(q+r-ship.q-ship.r))>1,'Ship clearance violated');
   }
  }
 }
 assert.notDeepEqual(c.initial(true,42).asteroids,c.initial(true,1984).asteroids);
});
test('battle seed is saved in room and validated by Firestore security rules',()=>{
 const rules=fs.readFileSync(path.join(__dirname,'../firestore.rules'),'utf8');
 assert.match(rules,/request\.resource\.data\.seed is int/);
 assert.match(source,/const seed=Number\.isInteger\(r\.seed\)/);
});

test('public lobby offers only multiplayer Gunstar versus Deck Fighter',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const rules=fs.readFileSync(path.join(__dirname,'../firestore.rules'),'utf8');
 assert.doesNotMatch(lobby,/local-battle\.html|<option value="swarm">/);
 assert.match(lobby,/GUNSTAR vs DECK FIGHTER/);
 assert.match(rules,/request\.resource\.data\.scenario == 'duel'/);
 assert.match(source,/r\.scenario==='swarm'\|\|hosts!==guests/);
});

test('local Swarm follows rulebook: no-asteroid ships face away; asteroid ships face Gunstar',()=>{
 const local=fs.readFileSync(path.join(__dirname,'../game.html'),'utf8');
 assert.match(local,/make\('GS-01','gunstar','star',5,6,0\)/);
 assert.match(local,/10\+2\*wave,r,0\)/);
 assert.match(local,/make\('GS-01','gunstar','star',0,6,0\)/);
 assert.match(local,/16\+2\*wave,r,3\)/);
 assert.doesNotMatch(local,/10\+2\*wave,r,3\)/);
});

test('three successive no-fire 1v1 turns preserve ship health and reset sealed flags',()=>{
 let state=c.initial(false);
 const start=JSON.parse(JSON.stringify(state.ships));
 for(let turn=1;turn<=3;turn++){
  state=c.apply(state,orders());
  assert.equal(state.turn,turn+1);
  assert.equal(state.phase,'orders');
  assert.equal(state.winner,null);
  assert.ok(Object.values(state.submitted).every(v=>v===false));
  for(const side of ['host','guest']){
   assert.equal(state.ships[side].hull,start[side].hull);
   assert.equal(state.ships[side].power,start[side].power);
   assert.equal(state.ships[side].dead,false);
  }
 }
});
test('three successive no-fire 2v2 turns preserve all four ships and independent slots',()=>{
 let state=c.initialDoubles(false);
 const start=JSON.parse(JSON.stringify(state.ships));
 const o=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'',fire:'none',target:''}]));
 for(let turn=1;turn<=3;turn++){
  state=c.apply(state,o);
  assert.equal(state.turn,turn+1);
  assert.equal(state.phase,'orders');
  assert.equal(state.winner,null);
  assert.equal(Object.keys(state.submitted).length,4);
  assert.ok(Object.values(state.submitted).every(v=>v===false));
  for(const slot of Object.keys(start)){
   assert.equal(state.ships[slot].hull,start[slot].hull);
   assert.equal(state.ships[slot].power,start[slot].power);
   assert.equal(state.ships[slot].dead,false);
  }
 }
});

test('a powerless 1v1 ship cannot fire and cannot spend negative power',()=>{
 const state=scenario();
 state.ships.host.power=0;
 state.ships.host.q=8;state.ships.host.r=6;state.ships.host.d=0;
 state.ships.guest.q=9;state.ships.guest.r=6;state.ships.guest.d=3;
 const next=c.apply(state,orders({plan:'',fire:'laser'},{plan:'',fire:'none'}));
 assert.equal(next.ships.host.power,0);
 assert.ok(next.log.some(x=>x.includes('INSUFFICIENT POWER')));
 assert.ok(!next.lastVolley.shots.some(x=>x.side==='host'));
});
test('a powerless 2v2 ship cannot fire while the other pilots resolve their turn',()=>{
 const state=c.initialDoubles(false);
 state.ships.host.power=0;
 const o=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'',fire:'none',target:''}]));
 o.host={plan:'',fire:'laser',target:'guest'};
 const next=c.apply(state,o);
 assert.equal(next.turn,2);
 assert.equal(next.ships.host.power,0);
 assert.ok(next.log.some(x=>x.includes('INSUFFICIENT POWER')));
 assert.ok(!next.lastVolley.shots.some(x=>x.side==='host'));
});
test('1v1 and 2v2 recharge never exceed maximum power',()=>{
 for(const doubles of [false,true]){
  const state=doubles?c.initialDoubles(false):scenario();
  state.ships.host.power=19;
  const o=doubles?Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'',fire:'none',target:''}])):orders();
  o.host={plan:'',fire:'guard'};
  const next=c.apply(state,o);
  assert.equal(next.ships.host.power,20);
  assert.ok(next.log.some(x=>x.includes('RECHARGES +5 POWER')));
 }
});

test('movement stage produces visible positions without firing or advancing the turn',()=>{
 const state=c.initialDoubles(false);
 const o=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'F',fire:'laser',arc:0}]));
 const next=c.apply(state,o,'move');
 assert.equal(next.phase,'targeting');
 assert.equal(next.turn,1);
 assert.equal(next.ships.host.q,3);
 assert.equal(next.ships.guest.q,15);
 assert.equal(next.lastVolley,undefined);
 assert.ok(Object.values(next.submitted).every(x=>x===false));
 assert.equal(next.movementOrders.host.plan,'F');
});
test('target selection phase proposes easiest legal targets and allows splitting lasers',()=>{
 const s=c.initialDoubles(false);
 s.ships.host.q=8;s.ships.host.r=6;s.ships.host.d=0;
 s.ships.guest.q=9;s.ships.guest.r=6;s.ships.guest.d=3;
 s.ships.guest2.q=9;s.ships.guest2.r=7;s.ships.guest2.d=3;
 const targets=c.weaponTargets(s,'host','laser',0,0);
 assert.equal(targets.length,2);
 assert.equal(targets[0].id,'guest');
 assert.ok(targets.every(t=>t.range<=10));
 const o=Object.fromEntries(Object.keys(s.ships).map(slot=>[slot,{plan:'',fire:'none',arc:0}]));
 o.host={plan:'',fire:'laser',arc:0,targets:{laser1:'guest',laser2:'guest2'}};
 const outcome=c.apply(s,o,'fire');
 const gun=outcome.lastVolley.shots.filter(x=>x.side==='host'&&x.kind==='laser');
 assert.equal(gun.length,2);
 assert.deepEqual(Array.from(gun,x=>[x.to.q,x.to.r]),[[9,6],[9,7]]);
 assert.equal(outcome.turn,2);
});
test('explicit HOLD FIRE does not auto-switch to another target',()=>{
 const s=c.initialDoubles(false);
 s.ships.host.q=8;s.ships.host.r=6;s.ships.host.d=0;
 s.ships.guest.q=9;s.ships.guest.r=6;s.ships.guest2.q=9;s.ships.guest2.r=7;
 const o=Object.fromEntries(Object.keys(s.ships).map(slot=>[slot,{plan:'',fire:'none',arc:0}]));
 o.host={plan:'',fire:'laser',arc:0,targets:{laser1:'none',laser2:'guest2'}};
 const result=c.apply(s,o,'fire');
 assert.equal(result.lastVolley.shots.filter(x=>x.side==='host').length,1);
 assert.equal(result.lastVolley.shots.find(x=>x.side==='host').to.r,7);
});
test('Swarm movement and firing stages are separate and default targets are ranked',()=>{
 const s=c.initialSwarm(false);
 const o={host:{plan:'',fire:'laser',arc:0},guest:{plan:'',fire:'laser',fleetPlans:{}}};
 const moved=c.apply(s,o,'move');
 assert.equal(moved.phase,'targeting');assert.equal(moved.turn,1);
 const eligible=c.weaponTargets(moved,'host','laser',0,0);
 assert.ok(eligible.length>1);
 assert.ok(eligible.every((v,i,a)=>i===0||a[i-1].toHit<=v.toHit));
 const choice=eligible[eligible.length-1].id;
 const fired=c.apply(moved,{...o,host:{...o.host,targets:{laser1:choice,laser2:'none'}}},'fire');
 assert.equal(fired.turn,2);assert.equal(fired.phase,'orders');
 assert.ok(fired.lastVolley.shots.filter(x=>x.side==='host'&&x.kind==='laser').length<=1);
});

test('best-target picker includes targeting-system and engine damage in displayed hit threshold',()=>{
 const state=c.initialDoubles(false);
 state.ships.host.q=8;state.ships.host.r=6;state.ships.host.d=0;
 state.ships.host.engine=4;state.ships.host.aim=3;state.ships.host.hull=0;
 state.ships.guest.q=9;state.ships.guest.r=6;state.ships.guest.lastMove=1;
 state.ships.guest2.q=9;state.ships.guest2.r=7;state.ships.guest2.lastMove=0;
 const options=c.weaponTargets(state,'host','laser',0,0);
 assert.equal(options.length,2);
 // Range 1, base 3, targeting damage +3 => 6; target stationary receives -1.
 assert.equal(options.find(x=>x.id==='guest').toHit,6);
 // Range 2, base 3, targeting damage +3, stationary -1 => 6.
 assert.equal(options.find(x=>x.id==='guest2').toHit,6);
 assert.equal(options[0].id,'guest');
});
test('declared firing target is locked even when another target is a better shot',()=>{
 const state=c.initialDoubles(false);
 state.ships.host.q=8;state.ships.host.r=6;state.ships.host.d=0;
 state.ships.guest.q=9;state.ships.guest.r=6;
 state.ships.guest2.q=9;state.ships.guest2.r=7;
 const choices=c.weaponTargets(state,'host','laser',0,0);
 assert.equal(choices[0].id,'guest');
 const o=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'',fire:'none',arc:0}]));
 o.host={plan:'',fire:'laser',arc:0,targets:{laser1:'guest2',laser2:'none'}};
 const resolved=c.apply(state,o,'fire');
 const shots=resolved.lastVolley.shots.filter(x=>x.side==='host');
 assert.equal(shots.length,1);
 assert.equal(shots[0].to.q,9);assert.equal(shots[0].to.r,7);
});

test('movement eliminates last 1v1 defender before targeting phase',()=>{
 const state=c.initial(false),o=orders();
 state.ships.guest.q=0;state.ships.guest.r=6;state.ships.guest.d=3;
 o.guest.plan='F';
 const after=c.apply(state,o,'move');
 assert.equal(after.phase,'finished');
 assert.equal(after.winner,'STAR LEAGUE');
 assert.equal(after.turn,1);
 assert.ok(after.log.some(x=>x.includes('BATTLE OVER DURING MOVEMENT')));
});
test('mutual off-map loss during movement ends in a draw without targeting',()=>{
 const state=c.initial(false),o=orders();
 state.ships.host.q=18;state.ships.host.r=6;state.ships.host.d=0;
 state.ships.guest.q=0;state.ships.guest.r=6;state.ships.guest.d=3;
 o.host.plan='F';o.guest.plan='F';
 const after=c.apply(state,o,'move');
 assert.equal(after.phase,'finished');
 assert.equal(after.winner,'DRAW');
});
test('all killed pilots count as defeat in the 2v2 victory check',()=>{
 const state=c.initialDoubles(false);
 state.ships.guest.pilot=6;state.ships.guest2.pilot=6;
 const o=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{plan:'',fire:'none',arc:0}]));
 const ended=c.apply(state,o,'move');
 assert.equal(ended.phase,'finished');
 assert.equal(ended.winner,'STAR LEAGUE');
});

test('Firestore allows movement-only victory without forcing target declaration',()=>{
 const rules=fs.readFileSync(path.join(__dirname,'../firestore.rules'),'utf8');
 assert.match(rules,/resource\.data\.phase == 'orders'[\s\S]*?request\.resource\.data\.phase in \['targeting','finished'\]/);
});

test('Swarm vessels fire one forward laser apiece',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.q=8; battle.ships.host.r=6;
 for(const ship of Object.values(battle.fleet)){ship.q=9;ship.r=6;ship.d=3}
 const result=c.apply(battle,{host:{plan:'',fire:'none'},guest:{plan:'',fire:'laser',fleetPlans:{}}},'fire');
 const shots=result.lastVolley.shots.filter(x=>x.side==='guest'&&x.kind==='laser');
 assert.equal(shots.length,14);
});
test('Swarm ships with a lost laser cannot fire',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.q=8; battle.ships.host.r=6;
 for(const ship of Object.values(battle.fleet)){ship.q=9;ship.r=6;ship.d=3}
 battle.fleet['SW-01'].laserLoss=1;
 const result=c.apply(battle,{host:{plan:'',fire:'none'},guest:{plan:'',fire:'laser',fleetPlans:{}}},'fire');
 assert.equal(result.lastVolley.shots.filter(x=>x.side==='guest').length,13);
});

test('a single successful laser hit destroys a Swarm Ship without a damage-table survival roll',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.q=8;battle.ships.host.r=6;battle.ships.host.d=0;
 for(const [id,ship] of Object.entries(battle.fleet)){
  if(id!=='SW-01')ship.dead=true;
 }
 battle.fleet['SW-01'].q=9;battle.fleet['SW-01'].r=6;
 const fire={host:{plan:'',fire:'laser',arc:0,targets:{laser1:'SW-01',laser2:'none'}},guest:{plan:'',fire:'none',fleetPlans:{}}};
 let confirmed=false;
 for(let turn=1;turn<=25;turn++){
  battle.turn=turn;
  const outcome=c.apply(battle,fire,'fire');
  if(outcome.lastVolley.shots.some(shot=>shot.side==='host'&&shot.hit)){
   assert.equal(outcome.fleet['SW-01'].dead,true);
   assert.equal(outcome.fleet['SW-01'].hp,0);
   assert.ok(outcome.log.some(line=>line.includes('SW-01 DESTROYED')));
   confirmed=true;break;
  }
 }
 assert.ok(confirmed,'Expected a hit in 25 deterministic turns');
});

test('Swarm laser uses printed stationary-target bonus',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.q=8;battle.ships.host.r=6;battle.ships.host.d=0;
 battle.ships.host.lastMove=0;
 for(const [id,ship] of Object.entries(battle.fleet)){
  if(id!=='SW-01')ship.dead=true;
 }
 battle.fleet['SW-01'].q=9;battle.fleet['SW-01'].r=6;battle.fleet['SW-01'].d=3;
 const result=c.apply(battle,{host:{plan:'',fire:'none'},guest:{plan:'',fire:'laser',fleetPlans:{}}},'fire');
 const line=result.log.find(x=>x.startsWith('SW-01 LASER → GS-01:'));
 assert.ok(line,'Swarm laser should fire from its forward arc');
 // Base 4 + zero range increment -1 for a stationary Gunstar = 3.
 assert.match(line,/VS 3 /);
});

test('Swarm craft are explicitly limited to three movement hexes',()=>{
 const s=c.initialSwarm(false);
 assert.equal(s.fleet['SW-01'].type,'swarm');
 assert.equal(s.fleet['SW-01'].q,10);
 const moves={host:{plan:'',fire:'none'},guest:{plan:'',fire:'none',fleetPlans:{'SW-01':'FFF'}}};
 const out=c.apply(s,moves,'move');
 assert.equal(out.fleet['SW-01'].q,13);
 assert.equal(out.fleet['SW-01'].lastMove,3);
});
test('Swarm craft cannot plot four moves while the Gunstar can',()=>{
 const s=c.initialSwarm(false);
 const moves={host:{plan:'FFFF',fire:'none'},guest:{plan:'',fire:'none',fleetPlans:{'SW-01':'FFFF'}}};
 const out=c.apply(s,moves,'move');
 assert.equal(out.ships.host.q,9);
 assert.equal(out.fleet['SW-01'].q,10);
 assert.equal(out.fleet['SW-01'].lastMove,0);
 assert.ok(out.log.some(line=>line.includes('SW-01 INVALID VECTOR')));
});

test('Swarm movement resolves ship IDs in order before the Gunstar',()=>{
 const battle=c.initialSwarm(false);
 const out=c.apply(battle,{host:{plan:'F',fire:'none'},guest:{plan:'',fire:'none',fleetPlans:{'SW-01':'F','SW-02':'F'}}},'move');
 const log=out.log;
 const a=log.findIndex(x=>x.includes('SW-01 VECTOR'));
 const b=log.findIndex(x=>x.includes('SW-02 VECTOR'));
 const gun=log.findIndex(x=>x.includes('GS-01 VECTOR'));
 assert.ok(a>=0&&b>=0&&gun>=0);
 assert.ok(a<b&&b<gun,'Swarm numerical movement must resolve ahead of Gunstar movement');
});

test('Swarm lasers resolve before Gunstar weapons during online Swarm firing',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.q=8;battle.ships.host.r=6;battle.ships.host.d=0;
 for(const [id,ship] of Object.entries(battle.fleet)){
  if(id!=='SW-01')ship.dead=true;
  else{ship.q=9;ship.r=6;ship.d=3}
 }
 const out=c.apply(battle,{host:{plan:'',fire:'laser',arc:0,targets:{laser1:'SW-01',laser2:'none'}},guest:{plan:'',fire:'laser',fleetPlans:{}}},'fire');
 const swarm=out.log.findIndex(line=>line.startsWith('SW-01 LASER'));
 const star=out.log.findIndex(line=>line.startsWith('GS-01 LASER'));
 assert.ok(swarm>=0&&star>=0,'Both ships must attempt a shot');
 assert.ok(swarm<star,'Swarm fire must resolve before Gunstar fire');
});

test('damaging asteroid collision immediately destroys a Swarm Ship',()=>{
 const initial=c.initialSwarm(false).fleet['SW-01'];
 let collided=false;
 for(let turn=1;turn<=40;turn++){
  const ship=JSON.parse(JSON.stringify(initial)),events=[];
  const rock=new Set([ship.q+','+ship.r]);
  if(c.asteroidCollision(ship,rock,turn,'guest',0,3,events)){
   collided=true;
   assert.equal(ship.dead,true);
   assert.equal(ship.hp,0);
   assert.ok(events.some(line=>line.includes('SWARM SHIP DESTROYED BY ASTEROID COLLISION')));
   break;
  }
 }
 assert.ok(collided,'Expected a deterministic collision in 40 checked turns');
});

for(const teamSize of [1,2])test('release gate: '+teamSize+'v'+teamSize+' plays through four legitimate turns to an off-map victory',()=>{
 let state=teamSize===1?c.initial(false):c.initialDoubles(false);
 const slots=Object.keys(state.ships);
 for(let round=1;round<=4;round++){
  const orders=Object.fromEntries(slots.map(slot=>[slot,{
   plan:slot.startsWith('guest')?(round===4?'FF':'FFFFF'):'',
   fire:'none',arc:0,targets:{}
  }]));
  state=c.apply(state,orders,'move');
  if(round===4){
   assert.equal(state.phase,'finished');
   assert.equal(state.winner,'STAR LEAGUE');
   assert.equal(state.turn,4);
  }else{
   assert.equal(state.phase,'targeting');
   state=c.apply(state,orders,'fire');
   assert.equal(state.phase,'orders');
   assert.equal(state.turn,round+1);
   assert.equal(state.winner,null);
  }
 }
 for(const slot of slots.filter(slot=>slot.startsWith('guest')))
  assert.equal(state.ships[slot].dead,true);
 for(const slot of slots.filter(slot=>slot.startsWith('host')))
  assert.equal(state.ships[slot].dead,false);
});

test('live multiplayer resolution errors remain visible and do not spin the resolve button',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.match(source,/resolutionError\?'RESOLUTION FAILED:/);
 assert.match(source,/!resolutionError&&autoAttemptTurn!==phaseKey/);
 assert.match(source,/catch\(e\)\{resolutionError=e\?\.message\|\|String\(e\)/);
 assert.doesNotMatch(source,/\$\('resolve'\)/);
 assert.match(source,/setTimeout\(\(\)=>resolveTurn\(\)/);
});

test('milestone 2: 1v1 and 2v2 share temporary status lifecycle and speed conflict precedence',()=>{
 const ships=[c.initial(false).ships.host,c.initialDoubles(false).ships.host2];
 for(const [i,ship] of ships.entries()){
  ship.lastMove=4;ship.nextConstant=1;ship.nextHalf=1;ship.nextRestrict=1;ship.nextStabilizer=1;
  const events=[];
  c.endTurnDamageOnline(ship,1,i?'host2':'host',events);
  assert.equal(ship.stabilizer,1);
  assert.equal(ship.restrict,null,'Stabilizer overrides simultaneous steering restriction');
  assert.equal(ship.constant,null,'Speed lock is postponed');
  assert.equal(ship.half,1);
  assert.equal(ship.deferredSpeedTurns,1);
  assert.equal(ship.deferredSpeedTarget,4);
  c.endTurnDamageOnline(ship,2,i?'host2':'host',events);
  assert.equal(ship.half,1);
  assert.equal(ship.deferredSpeedTurns,0);
  assert.equal(ship.constant,null,'Second restricted turn must finish before speed lock');
  c.endTurnDamageOnline(ship,3,i?'host2':'host',events);
  assert.equal(ship.half,0);
  assert.equal(ship.constant,4,'Original pre-conflict speed must be restored');
  assert.ok(events.some(line=>line.includes('SPEED CONFLICT')));
 }
});
test('milestone 2: pilot and gunner injury recovery transitions apply to both federation ships',()=>{
 for(const slot of ['host','host2']){
  const ship=slot==='host'?c.initial(false).ships.host:c.initialDoubles(false).ships.host2;
  ship.pilot=3;ship.unconsciousPilot=2;
  ship.gunner=4;ship.unconsciousGunner=2;
  const events=[];
  c.endTurnDamageOnline(ship,4,slot,events);
  assert.equal(ship.unconsciousPilot,1,'Pilot remains unconscious for next game turn');
  assert.equal(ship.unconsciousGunner,1,'Gunner remains unconscious for next game turn');
  c.endTurnDamageOnline(ship,5,slot,events);
  assert.ok([0,1].includes(ship.unconsciousPilot));
  assert.ok([0,1].includes(ship.unconsciousGunner));
  assert.ok(events.some(line=>line.includes('PILOT')));
  assert.ok(events.some(line=>line.includes('GUNNER')));
 }
});
test('milestone 2: life-support expiry kills pilot without silently destroying the craft',()=>{
 for(const slot of ['host','guest','host2','guest2']){
  const state=slot.endsWith('2')?c.initialDoubles(false):c.initial(false);
  const ship=state.ships[slot];
  ship.life=1;ship.lastMove=2;
  const events=[];c.endTurnDamageOnline(ship,3,slot,events);
  assert.equal(ship.life,0);
  assert.equal(ship.pilot,6);
  assert.equal(ship.killedSpeed,2);
  assert.equal(ship.dead,false);
  assert.ok(events.some(line=>line.includes('LIFE SUPPORT EXPIRED')));
 }
});

test('milestone 2: normal movement damage limits and steering prohibitions are enforced',()=>{
 const ship=c.initial(false).ships.host;
 ship.engine=8;ship.hull=0;
 assert.equal(c.moveLimit(ship),1);
 assert.equal(c.turnLimit(ship),1);
 assert.throws(()=>c.predict(ship,'FF'),/Engine damage limits movement/);
 ship.engine=0;ship.restrict='noL';
 assert.throws(()=>c.predict(ship,'L'),/Steering restriction/);
 ship.restrict='lockF';
 assert.throws(()=>c.predict(ship,'R'),/Steering locked/);
});
test('milestone 2: locked steering and no-speed-change follow the local movement exception',()=>{
 const ship=c.initial(false).ships.host;
 ship.engine=8;
 // The forced single-step vector remains allowed under a steering lock.
 ship.restrict='lockL';
 assert.doesNotThrow(()=>c.predict(ship,'L'));
 assert.throws(()=>c.predict(ship,'F'),/Steering locked/);
 // Normal turning restrictions still apply to an unrestricted ship.
 ship.engine=4;ship.restrict=null;ship.constant=null;
 assert.equal(c.turnLimit(ship),2);
 assert.throws(()=>c.predict(ship,'LLL'),/System damage limits turns/);
 // A constant-speed restriction bypasses the normal turn cap, as in
 // the local FASA rules, without bypassing movement or speed limits.
 ship.constant=3;
 assert.doesNotThrow(()=>c.predict(ship,'LLL'));
 assert.throws(()=>c.predict(ship,'LL'),/Constant-speed damage requires/);
});
test('milestone 2: overlapping temporary damage is deterministic for all four pilots',()=>{
 for(const slot of ['host','guest','host2','guest2']){
  const state=slot.endsWith('2')?c.initialDoubles(false):c.initial(false);
  const ship=state.ships[slot],events=[];
  ship.lastMove=3;ship.nextRestrict=2;ship.nextStabilizer=1;
  c.endTurnDamageOnline(ship,6,slot,events);
  assert.equal(ship.stabilizer,1);
  assert.equal(ship.restrict,null);
  assert.equal(ship.nextRestrict,0);
  assert.equal(ship.nextStabilizer,0);
  assert.ok(events.some(x=>x.includes('STEERING RESTRICTION IGNORED')));
  c.endTurnDamageOnline(ship,7,slot,events);
  assert.equal(ship.stabilizer,0);
 }
});

test('milestone 2: all 36 printed damage-table cells produce their expected subsystem effects',()=>{
 // Force each damage row via the collision table, then choose an actual turn
 // yielding the required white die. Ko-Dan damage targets the pilot for W/K.
 for(let row=0;row<6;row++)for(let col=0;col<6;col++){
  const t=Array.from({length:4000},(_,i)=>i+1).find(t=>c.roll(t*3001+47)===col+1);
  assert.ok(t!==undefined,'A white die outcome must be reachable');
  const ship=c.initial(false).ships.guest,events=[];
  c.damageShip(ship,'laser',t,'guest',events,row+1);
  const code=c.damageRows[row][col];
  assert.ok(events[0].includes('TABLE '+(row+1)+': '+code));
  const expected={F:0,E:0,P:0,T:0,W:0,R:0,S:0,H:0,N:0,L:0,K:0,D:0,X:0};
  for(const part of code.split(',')){
   const key=part[0],amount=Number(part.slice(1))||1;
   expected[key]+=amount;
  }
  assert.equal(ship.hull||0,expected.F,'Fuselage mismatch in '+code);
  assert.equal(ship.engine||0,expected.E,'Engine mismatch in '+code);
  assert.equal(ship.power,20-expected.P,'Power mismatch in '+code);
  assert.equal(ship.aim||0,expected.T,'Targeting mismatch in '+code);
  assert.equal(ship.pilot||0,expected.K?6:expected.W,'Pilot injury mismatch in '+code);
  assert.equal(ship.nextRestrict||0,expected.R,'Steering damage mismatch in '+code);
  assert.equal(ship.nextStabilizer||0,expected.S,'Stabilizer damage mismatch in '+code);
  assert.equal(ship.nextHalf||0,expected.H,'Half-speed damage mismatch in '+code);
  assert.equal(ship.nextConstant||0,expected.N,'Constant-speed damage mismatch in '+code);
  assert.equal(ship.life||0,expected.L?6:0,'Life-support mismatch in '+code);
  assert.equal(!!ship.dead,!!expected.D,'Destruction mismatch in '+code);
  assert.equal(ship.hp,ship.dead?0:20-expected.F,'Remaining hull mismatch in '+code);
  if(expected.X){
   assert.ok(ship.laserLoss||ship.particleLost||ship.missileLost,'X must disable a weapon: '+code);
  }
 }
});

test('milestone 2: destroyed weapon groups are excluded before power-channel limits',()=>{
 const gun=c.initial(false).ships.host;gun.engine=8;gun.laserLoss=2;
 assert.deepEqual(Array.from(c.usableWeaponKinds(gun,'host',['laser','particle','missile'])),['particle','missile']);
 gun.particleLost=true;
 assert.deepEqual(Array.from(c.usableWeaponKinds(gun,'host',['laser','particle','missile'])),['missile']);
 gun.missileLost=true;
 assert.equal(c.usableWeaponKinds(gun,'host',['laser','particle','missile']).length,0);
});
test('milestone 2: gunner can fire after pilot death, but not after gunner incapacitation',()=>{
 const gun=c.initial(false).ships.host;gun.pilot=6;
 assert.equal(c.fireControlCrewReason(gun,'host'),null);
 gun.gunner=6;
 assert.match(c.fireControlCrewReason(gun,'host'),/GUNNER KILLED/);
 gun.gunner=0;gun.unconsciousGunner=1;
 assert.match(c.fireControlCrewReason(gun,'host'),/GUNNER UNCONSCIOUS/);
 const deck=c.initial(false).ships.guest;deck.pilot=6;
 assert.match(c.fireControlCrewReason(deck,'guest'),/PILOT KILLED/);
});
test('milestone 2: 2v2 gunstar pilot casualty does not prevent gunner firing while teammate remains alive',()=>{
 let state=c.initialDoubles(false);
 state.ships.host.pilot=6;state.ships.host.gunner=0;
 state.ships.host.q=4;state.ships.host.r=4;state.ships.host.d=0;
 state.ships.guest.q=7;state.ships.guest.r=4;
 for(const side of Object.keys(state.ships))state.ships[side].power=20;
 const order=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{
  plan:'',fire:slot==='host'?'laser':'none',arc:0,targets:{laser1:'guest',laser2:'guest'}
 }]));
 const afterMove=c.apply(state,order,'move');
 assert.equal(afterMove.phase,'targeting','Remaining teammate keeps battle alive');
 const outcome=c.apply(afterMove,order,'fire');
 assert.ok(outcome.log.some(x=>x.includes('HOST LASER')&&x.includes('GUEST')),
  'Gunner should resolve a laser attack despite dead pilot');
});

test('milestone 2: 2v2 shot threshold matches preview with shooter inside an asteroid hex',()=>{
 const state=c.initialDoubles(false);
 state.ships.host.q=4;state.ships.host.r=4;state.ships.host.d=0;
 state.ships.guest.q=5;state.ships.guest.r=4;state.ships.guest.lastMove=1;
 state.asteroids=['4,4'];
 const orders=Object.fromEntries(Object.keys(state.ships).map(slot=>[slot,{
  plan:'',fire:slot==='host'?'laser':'none',arc:0,targets:{laser1:'guest',laser2:'guest'}
 }]));
 const legal=c.weaponTargets(state,'host','laser',0,0,orders.host);
 const preview=legal.find(x=>x.id==='guest');
 assert.ok(preview,'Adjacent target must be legal');
 const clear=c.initialDoubles(false);
 clear.ships.host.q=4;clear.ships.host.r=4;clear.ships.host.d=0;
 clear.ships.guest.q=5;clear.ships.guest.r=4;clear.ships.guest.lastMove=1;
 const clearPreview=c.weaponTargets(clear,'host','laser',0,0,orders.host).find(x=>x.id==='guest');
 assert.equal(preview.toHit,clearPreview.toHit+1,'Asteroid should impose +1 target number');
 const fired=c.apply(state,orders,'fire');
 assert.ok(fired.log.some(x=>x.includes('HOST LASER')&&x.includes('VS '+preview.toHit)),
  'Resolved laser target number must equal the on-screen preview');
});

test('FASA p17: forced steering permits four turns, unrestricted movement does not',()=>{
 const ship=c.initial(false).ships.host;
 assert.throws(()=>c.predict(ship,'LLLL'),/System damage limits turns/);
 ship.restrict='lockL';
 assert.doesNotThrow(()=>c.predict(ship,'LLLL'));
 ship.restrict=null;ship.constant=4;
 assert.doesNotThrow(()=>c.predict(ship,'LLLL'));
});
test('FASA p19: photon target list includes clearable asteroid but laser target list excludes it',()=>{
 const s=c.initial(false);s.asteroids=['4,6'];s.ships.host.d=0;
 const targets=c.weaponTargets(s,'host','missile',0,0,{arc:0});
 assert.ok(targets.some(t=>t.id==='asteroid:4,6'));
 assert.ok(!c.weaponTargets(s,'host','laser',0,0,{arc:0}).some(t=>t.id==='asteroid:4,6'));
 const t=targets.find(t=>t.id==='asteroid:4,6');
 assert.equal(t.toHit,7,'Base 5 + one extra hex + asteroid +1');
 assert.deepEqual({...c.parseAsteroidTarget(t.id,c.rocksFor(s))},{q:4,r:6});
});
test('FASA p19: an empty asteroid hex can be cleared by a declared photon missile in 1v1 and 2v2',()=>{
 for(const mode of ['duel','doubles']){
  const orderSlots=mode==='duel'?['host','guest']:['host','guest','host2','guest2'];
  const base=mode==='duel'?c.initial(false):c.initialDoubles(false);
  base.asteroids=['4,6'];base.ships.host.q=2;base.ships.host.r=6;base.ships.host.d=0;
  const orders=Object.fromEntries(orderSlots.map(slot=>[slot,{plan:'',fire:slot==='host'?'missile':'none',targets:slot==='host'?{missile1:'asteroid:4,6'}:{},arc:0}]));
  const initialMissiles=base.ships.host.missiles;
  let cleared=false;
  for(let turn=1;turn<140;turn++){
   const s=structuredClone(base);s.turn=turn;
   const result=c.apply(s,orders,'fire');
   assert.equal(result.ships.host.missiles,initialMissiles-1,'Missile consumed even on miss');
   if(!result.asteroids.includes('4,6')){
    cleared=true;
    assert.ok(result.log.some(x=>/ASTEROID DESTROYED/.test(x)));
    assert.ok(result.lastVolley.shots.some(x=>x.kind==='missile'&&x.hit));
    break;
   }
  }
  assert.ok(cleared,mode+' can successfully target and clear empty asteroid hex');
 }
});
test('FASA p19: asteroid missile burst damages only starships occupying the target rock hex',()=>{
 const s=c.initialDoubles(false);s.asteroids=['4,6'];
 s.ships.guest.q=4;s.ships.guest.r=6;
 s.ships.guest2.q=5;s.ships.guest2.r=6;
 const hits={host:[],guest:[],host2:[],guest2:[]},events=[];
 c.missileBlast(s,c.rocksFor(s),{q:4,r:6},hits,events,'host');
 assert.equal(hits.guest.length,1);
 assert.equal(hits.guest2.length,0);
 assert.ok(!s.asteroids.includes('4,6'));
});

test('FASA p21: Swarm without asteroids faces away from Gunstar at printed wave coordinates',()=>{
 const battle=c.initialSwarm(false,1984);
 assert.deepEqual([battle.ships.host.q,battle.ships.host.r,battle.ships.host.d],[5,6,0]);
 assert.equal(battle.asteroids.length,0);
 for(let i=0;i<14;i++){
  const id='SW-'+String(i+1).padStart(2,'0');
  const fighter=battle.fleet[id];
  assert.deepEqual([fighter.q,fighter.r,fighter.d],[10+2*Math.floor(i/7),3+i%7,0]);
 }
 assert.equal(battle.fleet['SW-01'].type,'swarm');
 assert.deepEqual([battle.ships.guest.q,battle.ships.guest.d],[10,0]);
});
test('FASA p21: asteroid Swarm waves face Gunstar from opposite short edges',()=>{
 for(const seed of [1,1984,2026]){
  const battle=c.initialSwarm(true,seed);
  assert.deepEqual([battle.ships.host.q,battle.ships.host.r,battle.ships.host.d],[0,6,0]);
  const rocks=c.rocksFor(battle);
  assert.ok(rocks.size>0);
  for(let i=0;i<14;i++){
   const id='SW-'+String(i+1).padStart(2,'0');
   const fighter=battle.fleet[id];
   assert.deepEqual([fighter.q,fighter.r,fighter.d],[16+2*Math.floor(i/7),3+i%7,3]);
   assert.ok(!rocks.has(fighter.q+','+fighter.r),'Asteroids cannot overlap starting fighters');
  }
  assert.ok(!rocks.has('0,6'),'Gunstar starts in open space');
  assert.equal(battle.ships.guest.d,3);
 }
});

test('FASA p19: Gunstar can deliberately clear an empty asteroid hex in Swarm engine',()=>{
 const base=c.initialSwarm(false,1984);
 base.asteroids=['7,6'];
 base.ships.host.q=5;base.ships.host.r=6;base.ships.host.d=0;
 for(const ship of Object.values(base.fleet)){ship.q=15;ship.r=ship.r;ship.d=3}
 const target='asteroid:7,6';
 assert.ok(c.weaponTargets(base,'host','missile',0,0,{arc:0}).some(t=>t.id===target));
 let cleared=false;
 for(let turn=1;turn<70;turn++){
  const battle=structuredClone(base);battle.turn=turn;
  const result=c.apply(battle,{
   host:{plan:'',fire:'missile',arc:0,targets:{missile1:target}},
   guest:{plan:'',fire:'none',fleetPlans:{}}
  },'fire');
  assert.equal(result.ships.host.missiles,3);
  if(!result.asteroids.includes('7,6')){
   assert.ok(result.log.some(x=>x.includes('MISSILE DESTROYS ASTEROID AT 7,6')));
   assert.ok(result.lastVolley.shots.some(x=>x.kind==='missile'&&x.hit));
   cleared=true;break;
  }
 }
 assert.ok(cleared,'Swarm engine resolves hit and removes an empty asteroid hex');
});

test('House rule: every seeded asteroid field has 2 large clusters and 10-20 small asteroids',()=>{
 const seenCounts=new Set();
 for(let seed=1;seed<=120;seed++){
  const layout=c.generateAsteroidField(seed,[{q:2,r:6},{q:16,r:6}]);
  const large=layout.counters.filter(x=>x.type==='large');
  const small=layout.counters.filter(x=>x.type==='small');
  assert.equal(large.length,2);
  assert.ok(small.length>=10&&small.length<=20,'Small asteroid count '+small.length+' outside 10-20');
  seenCounts.add(small.length);
  assert.equal(layout.hexes.length,14+small.length);
  assert.equal(new Set(layout.hexes).size,layout.hexes.length,'Asteroid hexes overlap');
  assert.deepEqual(layout,c.generateAsteroidField(seed,[{q:2,r:6},{q:16,r:6}]),'Same seed must reproduce entire layout');
  for(const cluster of large){
   assert.equal(cluster.hexes.length,7);
   const [q,r]=cluster.hexes[0].split(',').map(Number);
   const offsets=[[0,0],[1,0],[0,1],[-1,1],[-1,0],[0,-1],[1,-1]];
   assert.deepEqual(Array.from(cluster.hexes),offsets.map(([dq,dr])=>[q+dq,r+dr].join(',')));
  }
  for(const id of layout.hexes){
   const [q,r]=id.split(',').map(Number);
   assert.ok(q>=0&&q<19&&r>=0&&r<13);
   for(const ship of [{q:2,r:6},{q:16,r:6}]){
    assert.ok(Math.max(Math.abs(q-ship.q),Math.abs(r-ship.r),Math.abs(q+r-ship.q-ship.r))>1,'Ship clearance violated');
   }
  }
 }
 assert.ok(seenCounts.size>=8,'Asteroid count must genuinely vary with seed');
 assert.ok(seenCounts.has(10)&&seenCounts.has(20),'Inclusive 10-20 endpoints must be reachable');
});
test('House rule: seeded asteroid maps use the same counts in online Duel, 2v2 and Swarm',()=>{
 for(const seed of [1,1984,2026,98374]){
  const duel=c.initial(true,seed),doubles=c.initialDoubles(true,seed),swarm=c.initialSwarm(true,seed);
  for(const battle of [duel,doubles,swarm]){
   const layout=c.generateAsteroidField(seed,battle.scenario==='swarm'?[battle.ships.host,...Object.values(battle.fleet)]:battle.scenario==='doubles'?Object.values(battle.ships):[{q:2,r:6},{q:16,r:6}]);
   assert.ok(layout.counters.filter(x=>x.type==='small').length>=10);
   assert.ok(layout.counters.filter(x=>x.type==='small').length<=20);
   assert.equal(c.rocksFor(battle).size,layout.hexes.length);
  }
 }
});
test('Local setup uses the same randomized small asteroid count and two large clusters',()=>{
 const local=fs.readFileSync(path.join(__dirname,'../game.html'),'utf8');
 assert.match(local,/function placeAsteroidCounters\(\)/);
 assert.match(local,/const total=2\+10\+mixedSeed%11/);
 assert.match(local,/if\(asteroids==='field'\)placeAsteroidCounters\(\)/);
 assert.doesNotMatch(local,/placeAsteroidCounters\(12\)/);
});

test('FASA Swarm Death Blossom rotates six facings then requires a mandatory recharge turn',()=>{
 const base=c.initialSwarm(false);
 base.ships.host.q=8;base.ships.host.r=6;base.ships.host.d=0;
 base.ships.host.power=6;
 for(const [id,ship] of Object.entries(base.fleet)){
  ship.q=12;ship.r=6;ship.d=0;
  if(id!=='SW-01')ship.dead=true;
 }
 const orders={host:{plan:'',fire:'blossom',blossomMissiles:[false,false,false,false,false,false]},guest:{plan:'',fire:'none',fleetPlans:{}}};
 const fired=c.apply(base,orders,'fire');
 assert.ok(fired.log.some(x=>x.includes('DEATH BLOSSOM ROTATION 1/6')));
 assert.equal(fired.log.filter(x=>x.includes('DEATH BLOSSOM ROTATION')).length,6);
 assert.equal(fired.ships.host.d,0);
 assert.equal(fired.ships.host.power,0);
 assert.equal(fired.ships.host.blossomRecharge,true);
 assert.equal(fired.ships.host.missiles,4);
 const moved=c.apply(fired,{host:{plan:'FFFF',fire:'laser'},guest:{plan:'',fire:'none',fleetPlans:{}}},'move');
 assert.equal(moved.ships.host.q,8,'Mandatory recovery prevents movement despite illegal queued vectors');
 const recovered=c.apply(moved,{host:{plan:'FFFF',fire:'laser'},guest:{plan:'',fire:'none',fleetPlans:{}}},'fire');
 assert.equal(recovered.ships.host.power,5);
 assert.equal(recovered.ships.host.blossomRecharge,false);
 assert.ok(!recovered.lastVolley.shots.some(x=>x.side==='host'),'No firing during recovery');
});
test('FASA Swarm Death Blossom rejects insufficient auxiliary power',()=>{
 for(const power of [0,1,3,11]){
  const s=c.initialSwarm(false);s.ships.host.power=power;
  const result=c.apply(s,{host:{plan:'',fire:'blossom'},guest:{plan:'',fire:'none',fleetPlans:{}}},'fire');
  assert.ok(result.log.some(x=>x.includes('DEATH BLOSSOM UNAVAILABLE')));
  assert.ok(!result.ships.host.blossomRecharge);
  assert.ok(!result.lastVolley.shots.some(x=>x.side==='host'));
 }
});

test('FASA Swarm Death Blossom permits per-facing laser arc and explicit HOLD FIRE targets',()=>{
 const s=c.initialSwarm(false);s.ships.host.power=7;
 const o={host:{plan:'',fire:'blossom',blossomArcs:[1,0,5,0,0,0],
   blossomTargets:Array.from({length:6},()=>({laser1:'none',laser2:'none',particle1:'none',missile1:'none'}))},
   guest:{plan:'',fire:'none',fleetPlans:{}}};
 const out=c.apply(s,o,'fire');
 assert.equal(out.log.filter(x=>x.includes('DEATH BLOSSOM ROTATION')).length,6);
 assert.equal(out.lastVolley.shots.filter(x=>x.side==='host').length,0);
 assert.equal(out.ships.host.power,0);
 assert.equal(out.ships.host.missiles,4);
});
test('FASA Swarm Death Blossom optional missile is expended and destroys hit Swarm before later shots',()=>{
 let found=false;
 for(let turn=1;turn<=100;turn++){
  const s=c.initialSwarm(false);s.turn=turn;
  s.ships.host.q=8;s.ships.host.r=6;s.ships.host.d=5;s.ships.host.power=5;
  for(const [id,ship] of Object.entries(s.fleet)){
   ship.q=9;ship.r=6;ship.d=3;
   if(!['SW-01','SW-02'].includes(id))ship.dead=true;
  }
  s.fleet['SW-02'].q=9;s.fleet['SW-02'].r=7;
  const o={host:{plan:'',fire:'blossom',blossomMissiles:[true,false,false,false,false,false],
    blossomTargets:[{laser1:'none',laser2:'none',particle1:'none',missile1:'SW-01'},...Array.from({length:5},()=>({laser1:'none',laser2:'none',particle1:'none'}))]},
    guest:{plan:'',fire:'none',fleetPlans:{}}};
  const out=c.apply(s,o,'fire');
  assert.equal(out.ships.host.missiles,3,'Explicit optional missile costs one ammunition');
  assert.equal(out.ships.host.power,0);
  const shot=out.lastVolley.shots.find(x=>x.side==='host'&&x.kind==='missile');
  assert.ok(shot,'First facing must fire selected missile');
  if(shot.hit){
   assert.equal(out.fleet['SW-01'].dead,true);
   assert.equal(out.fleet['SW-02'].dead,true,'Adjacent unprotected Swarm Ship is hit by missile blast');
   assert.ok(out.log.some(x=>x.includes('SW-02 DESTROYED DURING DEATH BLOSSOM')));
   found=true;break;
  }
 }
 assert.ok(found,'A successful deterministic Death Blossom missile should occur');
});

test('Milestone 2: actual multi-turn Swarm life-support expiry kills Gunstar pilot but preserves craft',()=>{
 const battle=c.initialSwarm(false);
 battle.ships.host.life=2;
 battle.ships.host.lastMove=2;
 const order={host:{plan:'',fire:'none'},guest:{plan:'',fire:'none',fleetPlans:{}}};
 const turn1=c.apply(battle,order,'fire');
 assert.equal(turn1.ships.host.life,1);
 assert.equal(turn1.ships.host.dead,false);
 assert.equal(turn1.winner,null);
 const turn2=c.apply(turn1,order,'fire');
 assert.equal(turn2.ships.host.life,0);
 assert.equal(turn2.ships.host.pilot,6);
 assert.equal(turn2.ships.host.dead,false);
 assert.equal(turn2.winner,'KO-DAN');
 assert.equal(turn2.phase,'finished');
 assert.ok(turn2.log.some(x=>x.includes('LIFE SUPPORT EXPIRED')));
});
test('Milestone 2: life support expiry in online Duel and 2v2 is not confused with hull destruction',()=>{
 for(const [mode,slot] of [['duel','host'],['doubles','host2']]){
  const battle=mode==='duel'?c.initial(false):c.initialDoubles(false);
  battle.ships[slot].life=2;
  battle.ships[slot].lastMove=3;
  const order=Object.fromEntries(Object.keys(battle.ships).map(x=>[x,{plan:'',fire:'none'}]));
  const turn1=c.apply(battle,order,'fire');
  const turn2=c.apply(turn1,order,'fire');
  assert.equal(turn1.ships[slot].life,1);
  assert.equal(turn2.ships[slot].pilot,6);
  assert.equal(turn2.ships[slot].dead,false);
  assert.ok(turn2.log.some(x=>x.includes('LIFE SUPPORT EXPIRED')));
 }
});
test('Milestone 2: full turn transitions preserve deferred-speed collision priority in Duel and 2v2',()=>{
 for(const mode of ['duel','doubles']){
  let state=mode==='duel'?c.initial(false):c.initialDoubles(false);
  const slot=mode==='duel'?'host':'host2';
  state.ships[slot].nextHalf=1;state.ships[slot].nextConstant=1;state.ships[slot].lastMove=3;
  const order=Object.fromEntries(Object.keys(state.ships).map(x=>[x,{plan:'',fire:'none'}]));
  state=c.apply(state,order,'fire');
  assert.equal(state.ships[slot].half,1);
  assert.equal(state.ships[slot].deferredSpeedTurns,1);
  assert.equal(state.ships[slot].constant,null);
  state=c.apply(state,order,'fire');
  assert.equal(state.ships[slot].half,1);
  assert.equal(state.ships[slot].deferredSpeedTurns,0);
  assert.equal(state.ships[slot].constant,null);
  state=c.apply(state,order,'fire');
  assert.equal(state.ships[slot].half,0);
  assert.equal(state.ships[slot].constant,3);
  assert.equal(state.ships[slot].deferredConstant,false);
 }
});

test('retired local AI engine remains separately available for historical regression coverage',()=>{
 const local=fs.readFileSync(path.join(__dirname,'../local-combat-engine.js'),'utf8');
 assert.match(local,/function moveLimit\(/);
 assert.match(local,/function asteroidCollision\(/);
 assert.match(source,/function moveLimit\(/);
 assert.match(source,/function asteroidCollision\(/);
});
test('multiplayer lobby hides entry forms after joining and uses live team roster subscriptions',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const controller=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 assert.match(lobby,/id="hostState"/);
 assert.match(lobby,/id="guestState"/);
 assert.match(lobby,/id="hostCount"/);
 assert.match(lobby,/id="guestCount"/);
 assert.doesNotMatch(lobby,/id="ready"/);
 assert.match(controller,/function showJoinedPanels\(joined\)/);
 assert.match(controller,/showJoinedPanels\(true\)/);
 assert.match(controller,/onSnapshot\(doc\(db,'rooms',room\)/);
 assert.match(controller,/renderRoster\('hostState'/);
 assert.match(controller,/renderRoster\('guestState'/);
 assert.doesNotMatch(controller,/const preferred=h<g/);
 assert.match(controller,/function openShipChoice\(request,roomData=null\)/);
 assert.match(controller,/const balanced=r=>launchBlockers\(r\)\.length===0/);
 assert.match(controller,/autoReadyPending/);
 assert.match(controller,/\[role\+'Ready'\]:true/);
 assert.doesNotMatch(lobby,/id="ready"/);
 assert.match(source,/participants\.every\(slot=>r\[slot\+'Ready'\]\)/);
});
test('multiplayer tactical HUD keeps decision-critical damage and phase controls',()=>{
 const online=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.match(online,/id="hudDuel"/);
 assert.match(online,/id="moveSubmit"/);
 assert.match(online,/id="submit"/);
 assert.match(online,/hud-redesign\.css/);
 for(const id of ['map','movementControls','targetingPanel','weaponTargetRows','hudDuel']){
  assert.match(online,new RegExp('id="'+id+'"'));
 }
 assert.match(css,/\.hud-system\.offline/);
});

test('Every new multiplayer match generates a fresh room seed before battle initialization',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 assert.match(lobby,/function freshBattleSeed\(previous\)/);
 assert.match(lobby,/while\(next===previous\)/);
 assert.match(lobby,/launchExpectedSeed=seed/);
 assert.match(lobby,/updateDoc\(doc\(db,'rooms',room\),\{seed,hostReady:false,guestReady:false,host2Ready:false,guest2Ready:false\}\)/);
 assert.match(lobby,/launchPreparing&&confirmed&&balanced\(data\)&&launchExpectedSeed!==null&&currentSeed\(data\)===launchExpectedSeed/);
 assert.match(source,/\['ended','finished'\]\.includes\(snap\.data\(\)\.phase\)&&snap\.data\(\)\.seed!==r\.seed/);
 assert.match(source,/const seed=Number\.isInteger\(r\.seed\)/);
 assert.match(source,/matchId:crypto\.randomUUID\(\)/);
});

test('private room can offer an authenticated CPU pilot without modifying Firestore membership rules',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 const page=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.match(page,/id="computerOption"/);
 assert.match(page,/id="addComputer"/);
 assert.match(lobby,/function generateComputerCallsign|const generateComputerCallsign=/);
 assert.match(lobby,/starfighter-ai-pilot/);
 assert.match(lobby,/starfighter-ai-pilot-2/);
 assert.match(lobby,/runTransaction\(bot\.db/);
 assert.match(lobby,/const side=hosts<guests\?'host':'guest'/);
 assert.match(lobby,/if\(hosts===guests\)throw Error/);
 assert.match(lobby,/ensureComputerReady\(code,data\)/);
 assert.match(battle,/initializeComputerPilot\(r\)/);
 assert.match(battle,/submitComputerOrder\(incoming,pilot\)/);
 assert.match(battle,/writeBatch\(pilot\.db\)/);
 assert.match(battle,/for\(const pilot of computerPilots\)/);
 assert.match(battle,/\['submitted\.'\+slot\]:true/);
});
test('CPU Gunstar and Deck Fighter produce legal sealed movement and fire targets',()=>{
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const coreStart=battle.indexOf('const dirs='),coreEnd=battle.indexOf('let visualEffects=null');
 const aiStart=battle.indexOf('function computerPlan('),aiEnd=battle.indexOf('async function submitComputerOrder',aiStart);
 assert.ok(coreStart>=0&&coreEnd>coreStart&&aiStart>coreEnd&&aiEnd>aiStart);
 const api=new Function(battle.slice(coreStart,coreEnd)+'\n'+battle.slice(aiStart,aiEnd)+'\nreturn {initial,apply,predict,computerOrders,computerTargets};')();
 for(const side of ['host','guest']){
  const init=api.initial(false,29817);
  const bot=api.computerOrders(init,side);
  assert.doesNotThrow(()=>api.predict(init.ships[side],bot.plan));
  const human={plan:'FF',fire:'laser+particle',arc:0,portLaserArc:0,starboardLaserArc:0};
  const orders=side==='host'?{host:bot,guest:human}:{host:human,guest:bot};
  const moved=api.apply(init,orders,'move');
  assert.equal(moved.phase,'targeting');
  const fire=api.computerTargets(moved,side);
  assert.ok(['guard','laser+particle','laser+particle+missile'].includes(fire.fire));
  assert.ok(fire.targets&&typeof fire.targets==='object');
 }
});
test('computer pilot submits independently authorized movement and targeting documents',async()=>{
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const coreStart=battle.indexOf('const dirs='),coreEnd=battle.indexOf('let visualEffects=null');
 const aiStart=battle.indexOf('function computerPlan('),aiEnd=battle.indexOf('async function initialize()',aiStart);
 const writes=[];
 const stubs=`const room='ABCDEFGH';
 const structuredClone=x=>JSON.parse(JSON.stringify(x));
 const $=()=>({textContent:''});
 const computerSubmissions=new Set();
 const doc=(_,...parts)=>parts.join('/');
 const writeBatch=()=>({set:(path,data)=>writes.push({path,data,type:'set'}),update:(path,data)=>writes.push({path,data,type:'update'}),commit:async()=>true});`;
 const api=new Function('writes',stubs+battle.slice(coreStart,coreEnd)+battle.slice(aiStart,aiEnd)+'return {initial,apply,computerOrders,submitComputerOrder};')(writes);
 const bot={slot:'guest',db:{},auth:{currentUser:{uid:'cpu-123'}}};
 const initial=api.initial(false,1948);initial.matchId='test-battle-uid';
 await api.submitComputerOrder(initial,bot);
 assert.match(writes[0].path,/combatOrders\/test-battle-uid_1_guest$/);
 assert.equal(writes[0].data.owner,'cpu-123');
 assert.deepEqual(writes[1].data,{'submitted.guest':true});
 const orders=api.computerOrders(initial,'guest');
 const next=api.apply(initial,{host:{plan:'FF',fire:'laser+particle',arc:0},guest:orders},'move');
 next.matchId='test-battle-uid';
 writes.length=0;
 await api.submitComputerOrder(next,bot);
 assert.match(writes[0].path,/combatOrders\/test-battle-uid_1_guest_target$/);
 assert.ok(writes[0].data.targets&&typeof writes[0].data.targets==='object');
 assert.deepEqual(writes[1].data,{'submitted.guest':true});
});

test('AI launch waits for confirmed server readiness and never signs in twice concurrently',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.match(lobby,/authStateReady/);
 assert.match(lobby,/session\.signInTask/);
 assert.match(lobby,/latestComputerSnapshot/);
 assert.match(lobby,/while\(latestComputerSnapshot\)/);
 assert.match(lobby,/!snap\.metadata\?\.hasPendingWrites/);
 assert.match(lobby,/!snap\.metadata\?\.fromCache/);
 assert.match(lobby,/launchWatchdog=setTimeout/);
 assert.match(battle,/auth\.currentUser\|\|\(await signInAnonymously\(auth\)\)\.user/);
});

test('pilot selects Gunstar or Deck Fighter before creating or joining room',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 for(const id of ['shipChoiceDialog','chooseGunstar','chooseDeckFighter','cancelShipChoice','gunstarAvailability','deckAvailability'])assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(lobby,/openShipChoice\(\{mode:'create',name\}\)/);
 assert.match(lobby,/openShipChoice\(\{mode:'join',code,name\},r\)/);
 assert.match(lobby,/function availableSlot\(r,side\)/);
 assert.match(lobby,/if\(!available\)throw Error/);
 assert.match(lobby,/const available=availableSlot\(data,side\)/);
 assert.match(lobby,/tx\.update\(ref,\{\[field\]:uid,\[available\+'Name'\]:name\}\)/);
 assert.match(lobby,/\$\(button\)\.disabled=count>=2/);
 assert.match(lobby,/\$\(button\)\.hidden=count>=2/);
 assert.match(lobby,/\$\('shipChoiceDialog'\)\.showModal\(\)/);
 assert.match(lobby,/\$\('shipChoiceDialog'\)\.addEventListener\('cancel'/);
 assert.doesNotMatch(lobby,/const preferred=h<g/);
});

test('movement controls sit immediately beneath the tactical map on multiplayer screen',()=>{
 const online=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 const map=online.indexOf('class="mapwrap"');
 const cmd=online.indexOf('id="flightCommandPanel"');
 const move=online.indexOf('id="movementControls"');
 const commit=online.indexOf('id="moveCommitWrap"');
 const fire=online.indexOf('FIRE CONTROL',cmd);
 const telemetry=online.indexOf('id="shipStatusSection"');
 const sidebar=online.indexOf('<aside class="right">');
 assert.ok(map>=0&&cmd>map&&move>cmd&&commit>move&&fire>commit&&telemetry>fire&&sidebar<=telemetry);
 assert.equal((online.match(/id="movementControls"/g)||[]).length,1);
 assert.equal((online.match(/id="moveSubmit"/g)||[]).length,1);
 assert.match(css,/\.battle-left>\.flight-command-panel/);
 assert.match(css,/\.battle-left \.mapwrap\{height:42vh/);
});

test('map legend and zoom tools are collapsed by default directly below the map',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const start=html.indexOf('<details id="mapToolsDetails"'),end=html.indexOf('</details>',start);
 assert.ok(start>0&&end>start);
 const contents=html.slice(start,end);
 assert.doesNotMatch(contents.split('>')[0],/\bopen\b/);
 assert.match(contents,/<summary[^>]*>Show map tools &amp; legend<\/summary>/);
 assert.match(contents,/class="legend"/);
 assert.match(contents,/class="map-tools"/);
 for(const id of ['zoomIn','zoomOut','center','toggleArcs','help']){
  assert.match(contents,new RegExp('id="'+id+'"'));
  assert.equal((html.match(new RegExp('id="'+id+'"','g'))||[]).length,1);
 }
 assert.ok(html.indexOf('id="mapToolsDetails"')<html.indexOf('id="flightCommandPanel"'));
});

test('battle links force a fresh multiplayer HUD page containing collapsed map controls',()=>{
 const lobby=fs.readFileSync(path.join(__dirname,'../lobby.js'),'utf8');
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.ok(lobby.includes('online-battle.html?ui=pilot-tutorial-v1#room='));
 assert.ok(html.includes('<details id="mapToolsDetails" class="map-tools-accordion"'));
 assert.ok(html.includes('hud-redesign.css?v='));
 assert.ok(!html.includes('<details id="mapToolsDetails" class="map-tools-accordion" open'));
});

test('multiplayer map removes redundant text and defaults to three zoom-in steps',()=>{
 const page=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const source=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 for(const id of ['mapHud','asteroidSync','heading','range','target'])assert.doesNotMatch(page,new RegExp('id="'+id+'"'));
 for(const label of ['SECTOR 01','ASTEROID FIELD ACTIVE','TARGET RANGE','FIRING SOLUTION'])assert.doesNotMatch(page,new RegExp(label));
 assert.match(source,/mapZoom=1\.45,inspectedSide/);
 assert.match(source,/\$\('center'\)\.onclick=\(\)=>\{mapZoom=1\.45;draw\(\)\}/);
 assert.doesNotMatch(source,/\$\('asteroidSync'\)|\$\('heading'\)|\$\('range'\)|\$\('target'\)/);
 assert.match(page,/id="mapToolsDetails"/);
});

test('multiplayer panels share accordion styling and three primary sections open by default',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 for(const id of ['tacticalGridSection','flightCommandPanel','fireControlSection','shipStatusSection','missionLogSection']){
  const start=html.indexOf('id="'+id+'"');
  assert.ok(start>0,'Missing accordion '+id);
  const element=html.slice(html.lastIndexOf('<details',start),html.indexOf('>',start)+1);
  assert.ok(element.includes('panel-accordion'),'Shared styling missing '+id);
  const shouldOpen=id==='tacticalGridSection'||id==='flightCommandPanel'||id==='fireControlSection';
  assert.equal(element.split(' ').includes('open>'),shouldOpen,'Incorrect default state: '+id);
 }
 assert.ok(html.includes('<details id="mapToolsDetails"'));
 assert.ok(css.includes('#mapToolsDetails>summary'));
 assert.ok(css.includes('font:700 11px/1.4 var(--font-display)'));
 for(const id of ['map','movementControls','moveSubmit','log','hudDuel','fleetStatus']){
  assert.equal(html.split('id="'+id+'"').length-1,1,'Duplicate or missing control '+id);
 }
});

test('flight command omits redundant plotting banner, zero-step status and nominal damage text',()=>{
 const page=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.doesNotMatch(page,/MOVEMENT CAPABILITY · AFTER DAMAGE/);
 assert.doesNotMatch(page,/id="movementRemaining"/);
 assert.match(page,/<div class="phase-bar" role="status" hidden>/);
 assert.match(page,/id="allowedMoves"/);
 assert.match(page,/id="allowedTurns"/);
 assert.doesNotMatch(battle,/\$\('movementRemaining'\)/);
 assert.doesNotMatch(battle,/Movement systems nominal — no damage restrictions/);
 assert.doesNotMatch(battle,/<span class="muted">HOLD POSITION<\/span>/);
 assert.match(css,/#movementRestrictions:empty/);
 assert.match(page,/id="moveSubmit"/);
});

test('movement limits show remaining steps and turns and vector buttons never open mobile keyboard',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.match(html,/<span>MOVEMENT STEPS<\/span>/);
 assert.match(html,/<span>VECTOR TURNS<\/span>/);
 assert.doesNotMatch(html,/<span>MAX MOVEMENT STEPS<\/span>|<span>MAX VECTOR TURNS<\/span>/);
 assert.match(battle,/const plannedSteps=plan\.length/);
 assert.match(battle,/const plannedTurns=\[\.\.\.plan\]\.filter/);
 assert.match(battle,/maximum-plannedSteps/);
 assert.match(battle,/turns-plannedTurns/);
 assert.match(battle,/function closeVectorKeyboard\(\)/);
 assert.match(battle,/\$\('plan'\)\.blur\(\)/);
 assert.doesNotMatch(battle,/\$\('plan'\)\.focus\(\)/);
 assert.ok(html.includes('online-battle.js?v='));
});

test('Fire Control is a separate accordion with no Death Blossom or extra button instructions',()=>{
 const page=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const battle=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const flight=page.indexOf('id="flightCommandPanel"'),fire=page.indexOf('id="fireControlSection"'),systems=page.indexOf('id="shipStatusSection"');
 assert.ok(flight>=0&&fire>flight&&systems>fire);
 assert.ok(page.includes('<summary class="bar panel-accordion-header">⌖ FIRE CONTROL</summary>'));
 const firePart=page.slice(fire,systems);
 assert.ok(firePart.includes('id="recharge"'));
 assert.ok(firePart.includes('id="fireCommitWrap"'));
 assert.ok(firePart.includes('id="submit"'));
 assert.ok(!page.includes('id="blossom"'));
 assert.ok(!page.includes('Death Blossom remains disabled'));
 assert.ok(!page.includes('Weapon selection follows the original'));
 assert.ok(battle.includes("$('fireControlSection').open=true"));
 assert.ok(battle.includes("$('fireControlSection').open=false"));
 assert.equal(page.split('id="fireControlSection"').length-1,1);
});

test('opponent sealed-order status is visible in amber next to tactical turn and phase',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.ok(html.includes('class="quick-phase-row"'));
 assert.ok(html.includes('id="quickTurn"'));
 assert.ok(html.includes('id="quickOpponent"'));
 assert.ok(js.includes("const opponents=activeSlots(state).filter(slot=>teamSide(slot)!==teamSide(role));"));
 assert.ok(js.includes("opponents.length===1?(sealed?'LOCKED':'PLANNING')"));
 assert.ok(css.includes('#quickOpponent{color:var(--amber)!important'));
 assert.ok(!html.includes('id="troubleshoot"'));
 assert.ok(!html.includes('id="resolve"'));
 assert.ok(!js.includes("$('resolve')"));
});

test('closed accordion hides all body padding and mobile map reduces letterbox height',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.ok(css.includes('.panel-accordion:not([open]) > .panel-accordion-content{display:none!important}'));
 assert.ok(css.includes('.panel-accordion:not([open]){height:auto!important;min-height:0!important;padding:0!important}'));
 assert.ok(css.includes('#mapToolsDetails:not([open]) > .map-tools-content{display:none!important}'));
 assert.ok(css.includes('height:clamp(240px,75vw,320px);min-height:0!important'));
 assert.ok(html.includes('hud-redesign.css?v='));
 assert.ok(html.includes('id="flightCommandPanel"'));
});

test('Flight Command automatically closes when targeting opens Fire Control',()=>{
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.ok(js.includes("if(phase==='targeting'){$('flightCommandPanel').open=false;$('fireControlSection').open=true}"));
 assert.ok(js.includes("if(movement){$('flightCommandPanel').open=true;$('fireControlSection').open=true}"));
});

test('committed movement stays visible in targeting and highlight stays over resolved ship',()=>{
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const page=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.ok(js.includes(" $('movementControls').hidden=false;"));
 assert.ok(js.includes("if(state.phase==='targeting')$('plan').value=state.movementOrders?.[role]?.plan||'';"));
 assert.ok(js.includes(" $('plan').readOnly=!canEdit;"));
 assert.ok(js.includes("if(state.phase==='targeting')$('preview').textContent='FINAL HEX '"));
 assert.ok(js.includes("const resolvedTargeting=state.phase==='targeting'&&role"));
 assert.ok(js.includes("if(previewing){try{projected=predict(pilot,"));
 assert.ok(js.includes("const actual=resolvedTargeting?(positions?.[role]||state.ships[role]):highlightedShip"));
 assert.ok(js.includes("hexPaint(actual.q,actual.r,null,'#6bf9db',2.4)"));
 assert.ok(!js.includes("hexPaint(projected.q,projected.r,'rgba(25,79,77,.36)'"));
 assert.ok(page.includes('online-battle.js?v='));
});

test('Map Tools uses a small inline combat-log-style disclosure',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.ok(html.includes('class="details-toggle map-tools-trigger"'));
 assert.ok(html.includes('Show map tools &amp; legend'));
 assert.ok(css.includes('#mapToolsDetails.map-tools-accordion>summary.map-tools-trigger'));
 assert.ok(css.includes('display:inline-flex!important'));
 assert.ok(css.includes('background:transparent!important'));
 assert.ok(!html.includes('◈ MAP TOOLS &amp; LEGEND'));
 assert.ok(html.includes('hud-redesign.css?v='));
});

test('complete tactical diagnostics live on own and enemy ship cards, without Detailed Systems',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 assert.ok(!html.includes('id="detailedSystemsSection"'));
 for(const id of ['flightDetail','weaponDetail','crewDetail','telemetryDetails','targetPenalty'])assert.ok(!html.includes('id="'+id+'"'));
 assert.ok(js.includes("hudCard(role,self,false)"));
 assert.ok(js.includes('hudCard(chosen,state.ships[chosen],!friendly,friendly)'));
 assert.ok(js.includes("hudGroup('WEAPONS / FIRE ARCS',weapons)"));
 assert.ok(js.includes("'CHANNELS',lostChannels?lostChannels+' LOST':'POWERED GROUPS'"));
 assert.ok(!js.includes("$('flightDetail')"));
 assert.ok(html.includes('hud-redesign.css?v='));
});

test('selected ship inspector supports friend and enemy alongside permanent own ship',()=>{
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.ok(js.includes('const choices=activeSlots(state).filter(slot=>slot!==role&&state.ships[slot]);'));
 assert.ok(js.includes('choices.includes(inspectedSide)?inspectedSide:'));
 assert.ok(js.includes('id="hudShipSelect"'));
 assert.ok(js.includes("friendly?'ALLY · ':'ENEMY · '"));
 assert.ok(js.includes('hudCard(chosen,state.ships[chosen],!friendly,friendly)'));
 assert.ok(js.includes("selector.onchange=()=>{inspectedSide=selector.value;updateHudVessels()}"));
 assert.ok(css.includes('.hud-vessel.friendly'));
});

test('all system damage is shown in red icon states with visible mechanical constraints',()=>{
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.ok(js.includes("hudGroup('VECTOR / MOVEMENT',movement)"));
 assert.ok(js.includes("hudGroup('WEAPONS / FIRE ARCS',weapons)"));
 assert.ok(js.includes("hudGroup('CREW / SURVIVAL',crew)"));
 assert.ok(js.includes("hudTile([icon,value,label,detail,condition='ok'])"));
 assert.ok(js.includes("hudGroup('CORE',core)"));
 assert.ok(!js.includes('hudSystemDetails('));
 assert.ok(!js.includes('hud-card-details'));
 assert.ok(css.includes('#hudDuel .hud-tile.damaged,#hudDuel .hud-tile.offline'));
 assert.ok(css.includes('#ed5361'));
});

// Execute the real HUD renderer in the same isolated VM as the combat engine.
// Only the input controls are mocked; targeting and rendering are production code.
const hudStart=source.indexOf('const hudPaths=');
const hudEnd=source.indexOf('function updateHudVessels()',hudStart);
assert.ok(hudStart>=0&&hudEnd>hudStart,'HUD source boundaries changed');
const escapeLine=source.split('\n').find(line=>line.startsWith('const escapeHtml='));
const sharedIconSource=fs.readFileSync(path.join(__dirname,'../combat-playback.js'),'utf8');
vm.runInContext(sharedIconSource.slice(sharedIconSource.indexOf('export const hudPaths='),sharedIconSource.indexOf('// Presentation only:')).replace('export const hudPaths=','const sharedHudPaths='),sandbox);
vm.runInContext(escapeLine+'\n'+source.slice(hudStart,hudEnd)+'\nthis.hudCard=hudCard;',sandbox);
function renderArcTiles(battle,slot,role=slot,values={}){
 sandbox.state=battle;
 sandbox.role=role;
 sandbox.document={getElementById:id=>({value:String(values[id]??0)})};
 const html=sandbox.hudCard(slot,battle.ships[slot],slot!==role);
 return [...html.matchAll(/class="hud-tile ([^"]+)" title="([^"]+)" aria-label="([^"]+)"/g)]
  .map(([,condition,title])=>({condition,title}));
}
function arcTile(tiles,label,value,condition,detail){
 assert.ok(tiles.some(tile=>tile.condition===condition&&tile.title===label+': '+value+' · '+detail),
  'Missing rendered '+condition+' tile '+label+': '+value+' · '+detail);
}

test('shared Gunstar and independent Deck Fighter HUD arcs reflect live controls and sealed orders',()=>{
 const battle=scenario();
 battle.phase='orders';
 battle.submitted={host:false,guest:false};
 battle.movementOrders={host:{arc:1},guest:{portLaserArc:5,starboardLaserArc:1}};
 for(const [arc,value] of [[0,'FWD'],[1,'STBD'],[5,'PORT'],[3,'AFT']]){
  arcTile(renderArcTiles(battle,'host','host',{arc}),'LASER ARC',value,'ok','2/2 MOUNTS ACTIVE');
 }
 let tiles=renderArcTiles(battle,'guest','guest',{portLaserArc:5,starboardLaserArc:1});
 arcTile(tiles,'L1 ARC','PORT','ok','FWD / PORT');
 arcTile(tiles,'L2 ARC','STBD','ok','FWD / STBD');
 arcTile(tiles,'L3 ARC','AFT','ok','FIXED REAR');
 tiles=renderArcTiles(battle,'guest','guest',{portLaserArc:0,starboardLaserArc:0});
 arcTile(tiles,'L1 ARC','FWD','ok','FWD / PORT');
 arcTile(tiles,'L2 ARC','FWD','ok','FWD / STBD');
 battle.submitted.guest=true;
 tiles=renderArcTiles(battle,'guest','guest',{portLaserArc:0,starboardLaserArc:0});
 arcTile(tiles,'L1 ARC','PORT','ok','FWD / PORT');
 arcTile(tiles,'L2 ARC','STBD','ok','FWD / STBD');
 battle.phase='targeting';
 arcTile(renderArcTiles(battle,'host','guest',{arc:3}),'LASER ARC','STBD','ok','2/2 MOUNTS ACTIVE');
 assert.ok(source.includes("for(const id of ['arc','portLaserArc','starboardLaserArc'])$(id).addEventListener('change',()=>{draw();updateHudVessels()})"));
});

test('laser arc selection changes legal targets and the actual firing volley',()=>{
 for(const [slot,enemy,offset,chosenOrders,expected] of [
  ['host','guest',[-1,1],{arc:1},[1,2]],
  ['host','guest',[-1,1],{arc:0},[]],
  ['guest','host',[0,-1],{portLaserArc:5,starboardLaserArc:1},[1,3]],
  ['guest','host',[0,-1],{portLaserArc:0,starboardLaserArc:1},[3]],
  ['guest','host',[-1,1],{portLaserArc:5,starboardLaserArc:1},[2,3]],
  ['guest','host',[-1,0],{portLaserArc:5,starboardLaserArc:1},[3]]
 ]){
  const battle=scenario();
  Object.assign(battle.ships[slot],{q:8,r:6,d:0});
  Object.assign(battle.ships[enemy],{q:8+offset[0],r:6+offset[1],d:3});
  const order={plan:'',fire:'laser',...chosenOrders};
  const count=slot==='host'?2:3;
  const eligible=Array.from({length:count},(_,i)=>i+1).filter(i=>c.weaponTargets(battle,slot,'laser',i-1,0,order).some(t=>t.id===enemy));
  assert.deepEqual(eligible,expected,slot+' targeting '+JSON.stringify(chosenOrders));
  order.targets=Object.fromEntries(eligible.map(i=>['laser'+i,enemy]));
  const outcome=c.apply(battle,slot==='host'?orders(order,{plan:'',fire:'none'}):orders({plan:'',fire:'none'},order));
  assert.equal(outcome.lastVolley.shots.filter(x=>x.side===slot&&x.kind==='laser').length,expected.length);
 }
});

test('mount damage updates live HUD icons and prevents the corresponding attacks',()=>{
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 for(const slot of ['host','guest']){
  const enemy=slot==='host'?'guest':'host',max=slot==='host'?2:3;
  for(let lost=0;lost<=max;lost++){
   const battle=scenario();
   battle.phase='targeting';
   battle.movementOrders={host:{arc:0},guest:{portLaserArc:5,starboardLaserArc:1}};
   const ship=battle.ships[slot];
   Object.assign(ship,{q:8,r:6,d:0,laserLoss:lost});
   Object.assign(battle.ships[enemy],{q:9,r:6,d:3});
   const remaining=max-lost;
   const tiles=renderArcTiles(battle,slot);
   if(slot==='host')arcTile(tiles,'LASER ARC','FWD',remaining===0?'offline':lost?'damaged':'ok',remaining+'/2 MOUNTS ACTIVE');
   else{
    arcTile(tiles,'L1 ARC','PORT',remaining<1?'offline':'ok','FWD / PORT');
    arcTile(tiles,'L2 ARC','STBD',remaining<2?'offline':'ok','FWD / STBD');
    arcTile(tiles,'L3 ARC','AFT',remaining<3?'offline':'ok','FIXED REAR');
   }
   const order={plan:'',fire:'laser',...battle.movementOrders[slot]};
   const outcome=c.apply(battle,slot==='host'?orders(order,{plan:'',fire:'none'}):orders({plan:'',fire:'none'},order));
   // Forward contact is in the first two mounts' firing arcs, but never the fixed rear.
   assert.equal(outcome.lastVolley.shots.filter(x=>x.side===slot&&x.kind==='laser').length,Math.min(remaining,2));
   if(slot==='guest'){
    // A directly rearward target can only be fired on by L3.
    Object.assign(battle.ships[enemy],{q:7,r:6});
    const rear=c.apply(battle,orders({plan:'',fire:'none'},order));
    assert.equal(rear.lastVolley.shots.filter(x=>x.side===slot&&x.kind==='laser').length,remaining===3?1:0);
   }
   ship.dead=true;
   assert.match(sandbox.hudCard(slot,ship,false),/class="hud-vessel destroyed"/);
  }
 }
 assert.ok(css.includes('#hudDuel .hud-vessel.destroyed .hud-tile'));
});

test('mission log has one directly visible detailed log without a duplicate latest event',()=>{
 for(const mode of ['online','local']){
  const html=fs.readFileSync(path.join(__dirname,'../'+mode+'-battle.html'),'utf8');
  const source=fs.readFileSync(path.join(__dirname,'../'+mode+'-battle.js'),'utf8');
  assert.equal(html.split('id="log"').length-1,1);
  assert.doesNotMatch(html,/latestEvent|combatLogDetails|Show full combat log|FULL COMBAT LOG/);
  assert.doesNotMatch(source,/latestEvent|combatLogDetails/);
  if(mode==='online')assert.match(html,/<summary class="bar panel-accordion-header">▤ MISSION LOG<\/summary><div class="panel-accordion-content"><div id="log" class="log">/);
  else assert.match(html,/<summary class="bar">MISSION LOG<\/summary><div id="log" class="log">/);
 }
});

test('all actual firing rolls have exact replay event indices in all scenarios',()=>{
 for(const mode of ['duel','doubles','swarm']){
  const s=mode==='duel'?c.initial(false):mode==='doubles'?c.initialDoubles(false):c.initialSwarm(false);
  s.ships.host.q=8;s.ships.host.r=6;s.ships.host.d=0;
  s.ships.guest.q=9;s.ships.guest.r=6;s.ships.guest.d=3;
  if(mode==='doubles'){s.ships.host2.q=8;s.ships.host2.r=7;s.ships.guest2.q=9;s.ships.guest2.r=7;}
  if(mode==='swarm'){const f=Object.values(s.fleet)[0];f.q=9;f.r=6;f.d=3;}
  const o=Object.fromEntries(Object.keys(s.ships).map(slot=>[slot,{plan:'',fire:'laser+particle+missile',arc:0}]));
  const next=c.apply(s,o,'fire');
  assert.ok(next.lastVolley.shots.length,mode);
  for(const shot of next.lastVolley.shots){
   assert.match(next.lastVolley.events[shot.eventIndex],/\d\+\d(?:=\d+)?\s+VS\s+\d+.*(?:HIT|MISS)\b/,mode);
  }
 }
});
test('fire replay releases one logged event at a time and completes only after the final delay',async()=>{
 const {runFirePlayback,firePlaybackEvents,playbackDelay}=await import('../combat-playback.js');
 const before={log:['PRIOR TURN']};
 const shot={eventIndex:1,kind:'laser',hit:true};
 const after={lastVolley:{events:['TURN 1','LASER 2D6 4+4=8 VS 5: HIT','DAMAGE RED 3 WHITE 2','DAMAGE RESULT: FUSELAGE 0 → 3'],shots:[shot]},winner:'STAR LEAGUE'};
 const beats=firePlaybackEvents(before,after);
 assert.equal(beats[1].shot,shot);assert.equal(beats[2].shot,null);
 assert.ok(playbackDelay(beats[1])>=1200);assert.ok(playbackDelay(beats[2])>=1000);
 const pending=[],revealed=[];let finished=false;
 runFirePlayback({before,after,onEvent:b=>revealed.push(b.line),onComplete:()=>finished=true,schedule:(fn,ms)=>{pending.push({fn,ms});return pending.length},unschedule:()=>{}});
 assert.equal(revealed.length,0);
 for(let i=0;i<beats.length;i++){pending.shift().fn();assert.equal(revealed.length,i+1);assert.equal(finished,false);}
 pending.shift().fn();assert.equal(finished,true);
 assert.equal(revealed.at(-1),'BATTLE OVER: STAR LEAGUE');
});
test('mission log precedes ship status and opens as firing commands close',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.ok(html.indexOf('id="missionLogSection"')<html.indexOf('id="shipStatusSection"'));
 assert.match(source,/function openFiringLog\(\)\{[\s\S]*?\$\('fireControlSection'\)\.open=false;\$\('missionLogSection'\)\.open=true/);
 assert.match(source,/if\(fireReplay\)\{draw\(\);return\}/);
});

test('mission log styles actual firing outcomes separately from red subsystem damage',async()=>{
 const {combatLogTone}=await import('../combat-playback.js');
 assert.equal(combatLogTone('STAR LEAGUE LASER 1 2D6 5+4=9 VS 6: HIT'),'hit');
 assert.equal(combatLogTone('KO-DAN LASER 2 2D6 1+2=3 VS 8: MISS'),'miss');
 for(const line of ['DAMAGE RED 2 WHITE 4 → TABLE 2: E1,N','GS-01 DAMAGE RESULT: ENGINE 0 → 1','DF-01 WEAPON DESTROYED: LASER','HOST PILOT UNCONSCIOUS NEXT TURN'])assert.equal(combatLogTone(line),'damage');
 assert.equal(combatLogTone('TURN 3'),'phase');
});

function computerAutomationFixture(){
 const js=fs.readFileSync(path.join(__dirname,'../online-battle.js'),'utf8');
 return new Function(js.slice(js.indexOf('const dirs='),js.indexOf('let visualEffects=null'))+
 js.slice(js.indexOf('function computerPlan('),js.indexOf('async function submitComputerOrder'))+
 'return {initial,initialDoubles,apply,predict,computerOrders,computerTargets,chooseComputerVector,rocksFor,distance,dirs};')();
}
test('CPU keeps maneuvering when human holds at its former preferred range',()=>{
 const api=computerAutomationFixture();
 const hold={plan:'',fire:'none',arc:0};
 for(const slot of ['host','guest']){
  let state=api.initial(false,1984);
  state.ships.host={...state.ships.host,q:6,r:6,d:0};
  state.ships.guest={...state.ships.guest,q:10,r:6,d:3};
  for(let turn=1;turn<=4;turn++){
   // isolate movement behavior from damage and power consumption
   const ship=state.ships[slot],original={q:ship.q,r:ship.r};
   const cpu=api.computerOrders(state,slot);
   assert.ok(cpu.plan.length,slot+' stalled at turn '+turn);
   assert.doesNotThrow(()=>api.predict(ship,cpu.plan));
   const moved=api.apply(state,slot==='host'?{host:cpu,guest:hold}:{host:hold,guest:cpu},'move');
   assert.ok(moved.ships[slot].lastMove>0);
   assert.notDeepEqual({q:moved.ships[slot].q,r:moved.ships[slot].r},original);
   assert.equal(moved.ships[slot==='host'?'guest':'host'].lastMove,0);
   state={...moved,turn:turn+1,phase:'orders'};
  }
 }
});
test('CPU holds when recharging or disabled but obeys mandatory constant speed',()=>{
 const api=computerAutomationFixture(),state=api.initial(false,1984),ship=state.ships.guest;
 ship.q=10;ship.r=6;ship.power=3;
 assert.equal(api.computerOrders(state,'guest').fire,'guard');
 assert.equal(api.computerOrders(state,'guest').plan,'');
 ship.constant=2;ship.restrict='lockF';
 const forced=api.computerOrders(state,'guest');
 assert.equal(forced.plan,'FF');
 assert.notEqual(forced.fire,'guard');
 assert.doesNotThrow(()=>api.predict(ship,forced.plan));
 ship.constant=null;ship.restrict=null;ship.power=20;ship.unconsciousPilot=1;
 assert.equal(api.computerOrders(state,'guest').plan,'');
});
test('CPU path planning avoids rocks and offboard vectors whenever a safe attacking route exists',()=>{
 const api=computerAutomationFixture(),s=api.initial(false,1984);
 const ship=s.ships.guest,target=s.ships.host;
 ship.q=9;ship.r=6;target.q=4;target.r=6;
 const rocks=new Set(['8,6']); // mandatory first hex for all non-hold vectors
 assert.equal(api.chooseComputerVector(ship,[target],rocks,1),'');
 const plan=api.chooseComputerVector(ship,[target],new Set(['7,6']),1);
 assert.ok(plan.length);
 let q=ship.q,r=ship.r,d=ship.d;
 for(const step of plan){q+=api.dirs[d][0];r+=api.dirs[d][1];assert.notEqual(q+','+r,'7,6');assert.ok(q>=0&&q<19&&r>=0&&r<13);d=(d+(step==='L'?5:step==='R'?1:0))%6}
});
test('offline duel and swarm use the same active computer vector decisions',async()=>{
 const local=await import('../local-combat-engine.js'),api=computerAutomationFixture();
 const state=local.initial(false,1984);
 state.ships.host.q=6;state.ships.guest.q=10;
 const plan=local.chooseComputerVector(state.ships.guest,[state.ships.host],local.rocksFor(state),1);
 assert.equal(plan,api.computerOrders(state,'guest').plan);
 assert.ok(plan.length);
 const swarm=local.initialSwarm(false,1984);
 const plans=local.activeFleet(swarm).map(([,ship])=>local.chooseComputerVector(ship,[swarm.ships.host],local.rocksFor(swarm),1));
 assert.ok(plans.filter(Boolean).length>=10);
 for(const [i,[,ship]] of local.activeFleet(swarm).entries())assert.doesNotThrow(()=>local.predict(ship,plans[i]));
});

test('movement and firing use one turn heading in all battle modes and preserve event order',async()=>{
 const local=await import('../local-combat-engine.js'),online=computerAutomationFixture();
 online.initialSwarm=c.initialSwarm;
 for(const engine of [online,local]){
  for(const mode of ['duel','doubles','swarm']){
   let s=mode==='duel'?engine.initial(false):mode==='doubles'?engine.initialDoubles(false):engine.initialSwarm(false);
   const heading=turn=>'TURN '+turn+(mode==='doubles'?' / 2v2':mode==='swarm'?' / 1v14 SWARM':'');
   const orders=Object.fromEntries(Object.keys(s.ships).map(slot=>[slot,{plan:'',fire:'none',arc:0}]));
   // Legacy duplicate headings must also disappear from the authoritative log.
   s.log=['TURN 0','OLD FIRE EFFECT','TURN 0','OLD MOVE EFFECT'];
   for(let turn=1;turn<=2;turn++){
    const moved=engine.apply(s,orders,'move');
    assert.equal(moved.phase,'targeting');
    assert.equal(moved.log.filter(x=>x===heading(turn)).length,1);
    const finished=engine.apply(moved,orders,'fire');
    assert.equal(finished.log.filter(x=>x===heading(turn)).length,1);
    const boundary=finished.log.indexOf('MOVEMENT COMPLETE · PILOTS MUST DECLARE WEAPON TARGETS');
    const firing=finished.lastVolley.events.slice(1);
    assert.ok(boundary>finished.log.indexOf(heading(turn)));
    assert.deepEqual(Array.from(finished.log.slice(boundary+1,boundary+1+firing.length)),Array.from(firing));
    assert.equal(finished.log.filter(x=>x==='TURN 0').length,1);
    assert.ok(finished.log.includes('OLD FIRE EFFECT')&&finished.log.includes('OLD MOVE EFFECT'));
    s=finished;
   }
  }
 }
});
test('legacy duplicate turn titles are removed without removing repeated actual dice or movement events',async()=>{
 const {normalizeCombatLog,firePlaybackEvents}=await import('../combat-playback.js');
 const dice='LASER 2D6 4+4=8 VS 5: HIT',header='TURN 2';
 assert.deepEqual(normalizeCombatLog([header,dice,header,dice,'TURN 1','TURN 1','VECTOR HOLD']),[header,dice,dice,'TURN 1','VECTOR HOLD']);
 const shot={eventIndex:1,kind:'laser',hit:true};
 const beats=firePlaybackEvents({log:[header,'VECTOR HOLD']},{lastVolley:{events:[header,dice],shots:[shot]}});
 assert.equal(beats.length,1);assert.equal(beats[0].shot,shot);
});
test('opponent sealed status remains in map header; redundant fire control notice has no empty space',()=>{
 const css=fs.readFileSync(path.join(__dirname,'../hud-redesign.css'),'utf8');
 assert.match(source,/otherSubmitted\?'':/);
 assert.match(source,/\$\('quickOpponent'\)\.textContent=opponentLabel/);
 assert.match(css,/#fireControlSection #status:empty\{display:none!important\}/);
});

test('photon default prefers nearest eligible enemy over easier asteroid and holds if no enemy',async()=>{
 const {defaultWeaponTarget,targetDescription}=await import('../tactical-inspection.js');
 const options=[{id:'asteroid:4,5',range:1,toHit:6},{id:'guest2',range:5,toHit:7},{id:'guest',range:4,toHit:8}];
 assert.equal(defaultWeaponTarget('missile',options),'guest');
 assert.equal(defaultWeaponTarget('missile',options.slice(0,1)),'none');
 assert.equal(defaultWeaponTarget('missile',[]),'none');
 const localEngine=await import('../local-combat-engine.js');
 for(const engine of [c,localEngine]){
  const battle=engine.initial(false,1984);
  battle.ships.host={...battle.ships.host,q:5,r:6,d:0};
  battle.ships.guest={...battle.ships.guest,q:9,r:6,d:3};
  battle.asteroids=['6,5'];
  const legal=engine.weaponTargets(battle,'host','missile',0,0,{arc:0});
  assert.ok(legal.some(t=>t.id==='asteroid:6,5')&&legal.some(t=>t.id==='guest'));
  assert.equal(defaultWeaponTarget('missile',legal),'guest');
 }

 assert.equal(defaultWeaponTarget('laser',options.slice(1)),'guest2');
 assert.equal(targetDescription({ships:{guest:{q:6,r:7}}},'guest'),'DF-01 · HEX 6,7');
 assert.equal(targetDescription({},'asteroid:4,5'),'CLEAR ASTEROID 4,5');
 assert.equal(targetDescription({fleet:{'SW-03':{q:9,r:5}}},'SW-03'),'SW-03 · HEX 9,5');
 const local=fs.readFileSync(path.join(__dirname,'../local-battle.js'),'utf8');
 assert.match(source,/targetDraft\[id\]=defaultWeaponTarget\(kind,legal\)/);
 assert.match(local,/targetDraft\[id\]=defaultWeaponTarget\(kind,options\)/);
 assert.match(local,/blossomTargets\[r\]\[key\]=defaultWeaponTarget\(kind,targets\)/);
});
test('map hex hit testing honors actual zoom, axial coordinates, mobile letterbox and bounds',async()=>{
 const {hexAtClientPoint}=await import('../tactical-inspection.js');
 for(const mode of ['local','online'])for(const zoom of [.6,1,1.45,1.8]){
  const width=1200,height=760,nq=19,nr=13;
  const R=(mode==='online'?Math.max(8,Math.min((width-36)/(Math.sqrt(3)*(nq+nr/2)),(height-32)/(1.5*nr+.5))):Math.min((width-50)/(Math.sqrt(3)*(nq+nr/2)),(height-50)/(1.5*nr+.5)))*zoom;
  const ox=width/2-Math.sqrt(3)*(nq/2+nr/4)*R,oy=height/2-1.5*(nr-1)/2*R;
  for(const rect of [{left:10,top:110,width:390,height:320},{left:25,top:100,width:1100,height:500}]){
   const canvas={width,height,getBoundingClientRect:()=>rect};
   const scale=Math.min(rect.width/width,rect.height/height),left=rect.left+(rect.width-width*scale)/2,top=rect.top+(rect.height-height*scale)/2;
   const geo={R,ox,oy,nq,nr};
   for(const [q,r] of [[8,6],[10,7],[5,5]]){
    const x=ox+Math.sqrt(3)*(q+r/2)*R,y=oy+1.5*r*R;
    assert.deepEqual(hexAtClientPoint(canvas,left+x*scale,top+y*scale,geo),{q,r});
   }
   assert.equal(hexAtClientPoint(canvas,rect.left-1,rect.top,geo),null);
  }
 }
});
test('hex contents show actual map fighter IDs and asteroid together, not dead or duplicate swarm entries',async()=>{
 const {hexContents}=await import('../tactical-inspection.js');
 const s={scenario:'swarm',ships:{host:{q:5,r:6},guest:{q:5,r:6}},fleet:{'SW-01':{q:5,r:6},'SW-02':{q:5,r:6,dead:true}}};
 assert.deepEqual(hexContents(s,{q:5,r:6},new Set(['5,6'])),['GS-01','SW-01','ASTEROID']);
 assert.deepEqual(hexContents(s,{q:6,r:7},new Set()),['EMPTY HEX']);
});

test('redundant pilots panel is removed while mission actions and fleet status are retained',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.doesNotMatch(html,/pilotsSection|id="hostOrder"|id="guestOrder"|id="extraOrders"/);
 const log=html.slice(html.indexOf('id="missionLogSection"'),html.indexOf('id="shipStatusSection"'));
 assert.match(log,/id="copyBattleReport"/);assert.match(log,/id="reportStatus"/);
 const fleet=html.slice(html.indexOf('id="shipStatusSection"'),html.indexOf('class="battle-actions"'));
 assert.match(fleet,/id="fleetStatus"/);
 assert.match(html,/<div class="battle-actions"><button id="reset"/);
 assert.match(html,/<span id="quickTurn">TURN <span id="turn">/);
 for(const id of ['turn','fleetStatus','reset','copyBattleReport','battleScenario'])assert.equal(html.split('id="'+id+'"').length-1,1);
 assert.doesNotMatch(source,/\$\('hostOrder'\)|\$\('guestOrder'\)|\$\('extraOrders'\)/);
 assert.match(source,/\$\('quickPhase'\)\.textContent/);
});

test('compact mission log hides dice and identifies weapons, callsigns and system icons',async()=>{
 const {compactLogRow,fighterLabel,hudPaths}=await import('../combat-playback.js');
 const row=compactLogRow('HOST2 LASER → GUEST2 2D6 4+5 VS 6 HIT [fire:host2>guest2#4]');
 assert.deepEqual(row,{type:'shot',id:'4',actor:'GS-02',target:'DF-02',weapon:'LASER',hit:true});
 assert.equal(fighterLabel('GS-02',{host2:'VIPER'}),'GS-02 · VIPER');
 assert.equal(fighterLabel('DF-02',{guest2:'WRAITH'}),'DF-02 · WRAITH');
 assert.equal(compactLogRow('KO-DAN DAMAGE RED 2 WHITE 4 → TABLE 2: E1,N'),null);
 assert.equal(compactLogRow('DF-02 ENGINE +1 → 1/10; max movement 4 hexes.'),null);
 const effect=compactLogRow('DF-02 DAMAGE RESULT: FUSELAGE 0 → 2 · ENGINE 0 → 1 · POWER 18 → 16 · GUNNER 1 → 2 · LASERS LOST 0 → 1 · STABILIZER 0 → 1 [impact:4]');
 assert.equal(effect.id,row.id);assert.equal(effect.target,row.target);
 assert.deepEqual(effect.effects.map(e=>e.icon),['hull','engine','power','crew','laser','gyro']);
 assert.ok(effect.effects.every(e=>hudPaths[e.icon]));
 assert.equal(compactLogRow('GS-01 MISSILE → SW-01: 3+4 VS 5 HIT [fire:GS-01>SW-01#7]').weapon,'PHOTON MISSILE');
 assert.equal(compactLogRow('GUEST ASTEROID HEX 4,6: 2D6 4+5=9 VS 6 COLLISION').text.includes('2D6'),false);
});

test('online and offline attack attribution survives deferred fire, splash and swarm destruction',async()=>{
 const {compactLogRow}=await import('../combat-playback.js');
 const local=await import('../local-combat-engine.js');
 for(const engine of [c,local])for(const mode of ['duel','doubles','swarm']){
  const battle=mode==='duel'?engine.initial(false):mode==='doubles'?engine.initialDoubles(false):engine.initialSwarm(false);
  Object.assign(battle.ships.host,{q:8,r:6,d:0});
  Object.assign(battle.ships.guest,{q:9,r:6,d:3});
  if(mode==='doubles'){Object.assign(battle.ships.host2,{q:8,r:7,d:0});Object.assign(battle.ships.guest2,{q:9,r:7,d:3});}
  if(mode==='swarm'){
   for(const [id,ship] of Object.entries(battle.fleet))if(id!=='SW-01')ship.dead=true;
   Object.assign(battle.fleet['SW-01'],{q:9,r:6,d:3});
  }
  const order=Object.fromEntries(Object.keys(battle.ships).map(slot=>[slot,{plan:'',fire:'laser+particle+missile',arc:0}]));
  let linked=0;
  for(let turn=1;turn<=10;turn++){
   battle.turn=turn;
   const next=engine.apply(battle,order,'fire'),events=next.lastVolley.events;
   const rows=events.map(compactLogRow),shots=new Map(rows.filter(r=>r?.type==='shot').map(r=>[r.id,r]));
   for(const shot of next.lastVolley.shots){
    const display=rows[shot.eventIndex];assert.equal(display.type,'shot');assert.equal(display.hit,shot.hit);
    assert.ok(display.actor&&display.target);
   }
   for(const [i,row] of rows.entries())if(row?.type==='damage'&&row.id!==undefined){
    linked++;assert.equal(shots.get(row.id)?.hit,true,mode+' linked to successful shot');
    assert.ok(i>Number(row.id),mode+' damage after originating shot');
    if(!row.effects.some(e=>e.icon==='asteroid'))assert.ok(i>Math.max(...next.lastVolley.shots.map(s=>s.eventIndex)),mode+' simultaneous damage deferred until volley ends');
    assert.ok(next.log.includes(events[i]),'current turn keeps all linked effects');
   }
  }
  assert.ok(linked>0,mode+' must produce linked effects');
 }
});

test('live compact renderer groups each damage effect under the correct shot and keeps teams distinct',async()=>{
 const {renderCombatLog,compactCombatReport}=await import('../combat-playback.js');
 // A small DOM fixture exercises actual renderer nesting without browser dependencies.
 class Node{
  constructor(tag){this.tag=tag;this.children=[];this.className='';this.textContent='';}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
  setAttribute(k,v){if(k==='class')this.className=v}
 }
 const previous=global.document;
 global.document={createElement:t=>new Node(t),createElementNS:(_,t)=>new Node(t),createTextNode:t=>({textContent:t,children:[]})};
 try{
  const el=new Node('div');
  const lines=['TURN 1','HOST LASER 1 2D6 4+4 VS 5 HIT [fire:host>guest#1]','GUEST LASER 1 2D6 3+3 VS 5 HIT [fire:guest>host#2]','GS-01 DAMAGE RESULT: POWER 20 → 18 [impact:2]','DF-01 DAMAGE RESULT: ENGINE 0 → 1 [impact:1]'];
  const names={host:'VIPER',guest:'WRAITH'};
  renderCombatLog(el,lines,x=>x,names);
  const report=compactCombatReport(lines,names);
  assert.doesNotMatch(report,/2D6|\[impact:|\[fire:/);
  assert.match(report,/LASER 1 · HIT\n  DF-01 · WRAITH · ENGINE 0 → 1/);
  const attacks=el.children.filter(x=>x.className.includes('log-attack'));
  assert.equal(attacks.length,2);
  const damage=attacks.map(a=>a.children.find(x=>x.className.includes('log-impact')));
  assert.equal(damage[0].children[0].textContent,'DF-01 · WRAITH');
  assert.equal(damage[1].children[0].textContent,'GS-01 · VIPER');
  assert.match(damage[0].children[0].className,/log-deck/);
  assert.match(damage[1].children[0].className,/log-gunstar/);
  assert.equal(damage[0].children[1].children[1].textContent,'ENGINE 0 → 1');
  assert.equal(damage[1].children[1].children[1].textContent,'POWER 20 → 18');
 }finally{global.document=previous}
});

test('pilot tutorial covers live room rules only and is offered once on the first active snapshot',async()=>{
 const {getTutorialPages}=await import('../pilot-tutorial.js');
 for(const mode of ['duel','doubles']){
  const pages=getTutorialPages(mode);
  assert.equal(pages.length,7);
  const text=JSON.stringify(pages);
  for(const expected of ['computer pilots','callsign','Commit Movement','Lock Weapon Targets','Recharge +5 power','Mission Log','Ship Status'])assert.ok(text.includes(expected),expected);
  assert.doesNotMatch(text,/swarm|death blossom|local AI/i);
 }
 assert.match(source,/if\(!old&&incoming.turn===1&&incoming.phase==='orders'&&!incoming.submitted\?\.\[role\]\)tutorial.offer\(\)/);
 assert.match(source,/createPilotTutorial\(\{dialog:\$\('helpDialog'\),helpButton:\$\('help'\)/);
 const html=fs.readFileSync(path.join(__dirname,'../online-battle.html'),'utf8');
 assert.equal(html.split('id="helpDialog"').length-1,1);
 assert.match(html,/id="tutorialNeverAsk"/);
 assert.doesNotMatch(html,/id="swarmControls"|id="saveSwarmPlan"|DEATH BLOSSOM|multiplayer swarm prototype/i);
 const lobby=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 assert.doesNotMatch(lobby,/local-battle\.html|<option value="swarm"/i);
});

test('tutorial opt-out persists, skip is temporary, and manual help always opens it',async()=>{
 const {createPilotTutorial,TUTORIAL_PREFERENCE}=await import('../pilot-tutorial.js');
 const stored=new Map();
 const storage={getItem:key=>stored.get(key),setItem:(key,value)=>stored.set(key,value)};
 class Node{
  constructor(){this.events={};this.classList={toggle(){}};this.children=[];this.open=false;}
  addEventListener(event,fn){this.events[event]=fn}
  click(){this.events.click?.()}
  focus(){}
  append(...nodes){this.children.push(...nodes)}
  replaceChildren(...nodes){this.children=nodes}
 }
 const previous=global.document;global.document={createElement:()=>new Node()};
 function fixture(){
  const nodes=new Map(),dialog=new Node(),help=new Node();
  dialog.querySelector=key=>{if(!nodes.has(key))nodes.set(key,new Node());return nodes.get(key)};
  dialog.showModal=()=>{dialog.open=true};
  dialog.close=()=>{dialog.open=false;dialog.events.close?.()};
  const tutorial=createPilotTutorial({dialog,helpButton:help,storage,getScenario:()=> 'doubles'});
  return {tutorial,dialog,help,el:id=>dialog.querySelector('#'+id)};
 }
 try{
  let f=fixture();
  assert.equal(f.tutorial.offer(),true);assert.equal(f.dialog.open,true);assert.equal(f.tutorial.offer(),false);
  f.el('tutorialSkip').click();assert.equal(f.dialog.open,false);assert.equal(stored.size,0);
  f=fixture();assert.equal(f.tutorial.offer(),true);
  f.el('tutorialNeverAsk').checked=true;f.el('tutorialStart').click();
  assert.equal(stored.get(TUTORIAL_PREFERENCE),'1');
  assert.equal(f.el('tutorialProgress').textContent,'STEP 1 OF 7');assert.equal(f.el('tutorialBack').disabled,true);
  f.el('tutorialNext').click();assert.equal(f.el('tutorialProgress').textContent,'STEP 2 OF 7');
  f.el('tutorialBack').click();assert.equal(f.el('tutorialProgress').textContent,'STEP 1 OF 7');
  for(let i=0;i<7;i++)f.el('tutorialNext').click();
  assert.equal(f.dialog.open,false);
  f=fixture();assert.equal(f.tutorial.offer(),false);assert.equal(f.dialog.open,false);
  f.help.click();assert.equal(f.dialog.open,true);assert.equal(f.el('tutorialProgress').textContent,'STEP 1 OF 7');
 }finally{global.document=previous}
});
