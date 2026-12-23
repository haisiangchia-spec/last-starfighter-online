export const hudPaths={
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

// Presentation only: authoritative combat outcomes remain in the battle state.
export function normalizeCombatLog(lines){
 const seen=new Set();
 return lines.filter(line=>{
  const match=/^TURN (\d+)(?: \/ .+)?$/.exec(line);
  if(!match)return true;
  if(seen.has(match[1]))return false;
  seen.add(match[1]);return true;
 });
}
export function firePlaybackEvents(before,after){
 const volley=after.lastVolley||{};
 let events=volley.events;
 if(!Array.isArray(events)){
  // Compatibility with older clients: find the overlap with the preceding log.
  const log=after.log||[],old=before.log||[];
  let count=log.length;
  for(let i=0;i<log.length;i++){
   const n=Math.min(log.length-i,old.length);
   if(n&&log.slice(i,i+n).every((line,j)=>line===old[j])){count=i;break}
  }
  events=log.slice(0,count).filter(line=>!line.startsWith('BATTLE OVER:'));
 }
 const shots=volley.shots||[],byEvent=new Map();
 let fallback=0;
 shots.forEach(shot=>{
  let index=shot.eventIndex;
  if(!Number.isInteger(index)){
   index=events.findIndex((line,i)=>i>=fallback&&/\d\+\d(?:=\d+)?\s+VS\s+\d+.*(?:HIT|MISS)\b/.test(line));
   fallback=index+1;
  }
  if(index>=0)byEvent.set(index,shot);
 });
 const priorHeadings=new Set((before.log||[]).filter(line=>/^TURN \d+(?: \/ .+)?$/.test(line)));
 const beats=events.map((line,i)=>({line,shot:byEvent.get(i)||null})).filter(beat=>!priorHeadings.has(beat.line));
 if(after.winner)beats.push({line:'BATTLE OVER: '+after.winner,shot:null});
 return beats;
}
export function playbackDelay(beat){
 if(beat.shot)return beat.shot.hit?1500:950;
 if(/DAMAGE|INJURY|DESTROY|EXPLODE|KILLED|RESTRICTION|BATTLE OVER|LIFE SUPPORT/i.test(beat.line))return 1200;
 return 750;
}
export function runFirePlayback({before,after,onEvent,onComplete,schedule=setTimeout,unschedule=clearTimeout}){
 const beats=firePlaybackEvents(before,after).filter(beat=>beat.shot||compactLogRow(beat.line));
 let index=0,timer=null,cancelled=false;
 const tick=()=>{
  if(cancelled)return;
  if(index===beats.length){onComplete();return}
  const beat=beats[index++];
  onEvent(beat,index,beats.length);
  timer=schedule(tick,playbackDelay(beat));
 };
 timer=schedule(tick,0);
 return ()=>{cancelled=true;unschedule(timer)};
}
export function combatLogTone(line){
 if(/\d\+\d(?:=\d+)?\s+VS\s+\d+.*(?:HIT|MISS)\b/.test(line))
  return /\bMISS(?:\s*\[fire:.*\])?\s*$/.test(line)?'miss':'hit';
 if(/DAMAGE|CREW HIT|INJURY|WOUND|KILLED|UNCONSCIOUS|DESTROY|EXPLODE|LIFE SUPPORT|MISSILE BLAST|COLLISION|RESTRICTION|STABILIZER DIE|LEFT STARFIELD|OFFLINE/i.test(line))return 'damage';
 if(/BATTLE OVER|\bTURN \d+\b|RECHARGE|DEATH BLOSSOM/i.test(line))return 'phase';
 return 'normal';
}
// Every display row is derived from the raw audit log; no roll values are shown.
const slots={host:'GS-01',host2:'GS-02',guest:'DF-01',guest2:'DF-02'};
const fighterId=id=>slots[id.toLowerCase()]||({'STAR LEAGUE':'GS-01','GUNSTAR':'GS-01','KO-DAN':'DF-01','DECK FIGHTER':'DF-01'}[id.toUpperCase()])||id.toUpperCase();
const slotOf=id=>Object.keys(slots).find(slot=>slots[slot]===id);
export function fighterLabel(id,names={}){
 const key=fighterId(id);
 if(key.startsWith('ASTEROID:'))return 'ASTEROID '+key.slice(9);
 const name=names[slotOf(key)];
 return name?key+' · '+name:key;
}
const fireTag=/ \[fire:([^>]+)>([^#]+)#(\d+)\]$/;
const impactTag=/ \[impact:(\d+)\]$/;
const idPattern=/^(GS-\d+|DF-\d+|SW-\d+|HOST2?|GUEST2?|STAR LEAGUE|KO-DAN|DECK FIGHTER|GUNSTAR)\b/i;
const dicePattern=/\s*(?:2D6\s+)?\d+\+\d+(?:=\d+)?\s+VS\s+\d+[: ]*/;
function effectIcon(text){
 if(/^FUSELAGE|^HULL|^DESTROYED|^EXPLODES/.test(text))return 'hull';
 if(/^ENGINE/.test(text))return 'engine';
 if(/^POWER/.test(text))return 'power';
 if(/^TARGETING/.test(text))return 'aim';
 if(/^PILOT/.test(text))return 'pilot';
 if(/^GUNNER/.test(text))return 'crew';
 if(/^LASER/.test(text))return 'laser';
 if(/^PARTICLE/.test(text))return 'particle';
 if(/^MISSILE/.test(text))return 'missile';
 if(/^STEERING/.test(text))return 'steer';
 if(/^STABILIZER/.test(text))return 'gyro';
 if(/^(HALF SPEED|NO SPEED CHANGE|CONSTANT SPEED|DEFERRED SPEED)/.test(text))return 'lock';
 if(/^LIFE SUPPORT/.test(text))return 'life';
 if(/^ASTEROID/.test(text))return 'asteroid';
 return 'alert';
}
function cleanEffect(text){
 return text.replace(/^FUSELAGE /,'HULL ').replace(/^DESTROYED YES$/,'DESTROYED')
  .replace(/^(PARTICLE CANNON|MISSILE RACK) YES$/,'$1 DESTROYED')
  .replace(/^(PILOT|GUNNER) (\d+) → 6$/,'$1 $2 → 6 · KILLED')
  .replace(/^LASERS LOST (\d+) → (\d+)$/,'LASERS LOST $1 → $2');
}
export function compactLogRow(line){
 const fire=fireTag.exec(line),impact=impactTag.exec(line);
 const raw=line.replace(fireTag,'').replace(impactTag,'');
 if(fire||dicePattern.test(raw)&&/\b(HIT|MISS)$/.test(raw)){
  const id=raw.match(idPattern)?.[0]||'';
  const weapon=raw.match(/\b(PHOTON MISSILE|MISSILE|PARTICLE(?: CANNON)?|LASER)(?: (\d+)(?=\s|$))?/);
  const actor=fighterId(fire?.[1]||id), target=fire?.[2]||raw.match(/→\s*(\S+)/)?.[1]?.replace(/:$/,'')||({'GS-01':'DF-01','DF-01':'GS-01'}[actor]||'');
  const kind=weapon?.[1]||'WEAPON',label=(kind==='PARTICLE'?'PARTICLE CANNON':kind==='MISSILE'?'PHOTON MISSILE':kind)+(weapon?.[2]&&kind==='LASER'?' '+weapon[2]:'');
  return {type:'shot',id:fire?.[3],actor,target:target?fighterId(target):'',weapon:label,hit:/\bHIT$/.test(raw)};
 }
 const result=raw.match(/^(.*?) DAMAGE RESULT: (.*)$/);
 if(result)return {type:'damage',id:impact?.[1],target:fighterId(result[1]||'UNKNOWN'),effects:result[2].split(' · ').map(text=>({icon:effectIcon(text),text:cleanEffect(text)}))};
 if(impact)return {type:'damage',id:impact[1],target:raw.match(idPattern)?.[0]||'',effects:[{icon:raw.includes('ASTEROID')?'asteroid':'hull',text:raw.replace(idPattern,'').trim()}]};
 // Raw dice/table diagnostics and duplicate explanatory rows are retained for auditing,
 // but not shown alongside the already-complete damage result.
 if(/ DAMAGE (?:RED|COLLISION SPEED) | WEAPON DESTRUCTION DIE | MISSILE BLAST → | PHOTON MISSILE EXPENDED | ALREADY DESTROYED| REPEATED LIFE SUPPORT HIT/.test(raw))return null;
 if(/^(GS-\d+|DF-\d+) (?:FUSELAGE |ENGINE \+|POWER \d+ →|TARGETING COMPUTER DAMAGED|STEERING RESTRICTION pending|STABILIZER DAMAGED:|HALF SPEED restriction pending|NO SPEED CHANGE restriction pending|CREW HIT:|LIFE SUPPORT DAMAGED:|WEAPON DESTROYED:|EXPLODES \/|PILOT KILLED —)/.test(raw))return null;
 if(/ (?:PILOT|GUNNER) INJURY \d+ [<>]/.test(raw))return null;
 const match=raw.match(idPattern);
 const text=raw.replace(dicePattern,' ').replace(/(STABILIZER) DIE \d+ → /,'$1: ').replace(/ (?:\d+ [<>]=? \d+)$/,'').trim();
 if(!text)return null;
 return {type:combatLogTone(raw)==='damage'?'notice':'normal',target:match?fighterId(match[0]):'',text:match?text.replace(idPattern,'').trim():text,tone:combatLogTone(raw)};
}
function iconElement(name){
 const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('class','hud-icon log-system-icon');svg.setAttribute('aria-hidden','true');
 svg.innerHTML=hudPaths[name]||hudPaths.alert;return svg;
}
function span(text,cls){const el=document.createElement('span');el.className=cls;el.textContent=text;return el}
function identity(id,names){
 const key=fighterId(id);
 return span(fighterLabel(key,names),'log-fighter '+(key.startsWith('GS-')?'log-gunstar':key.startsWith('DF-')||key.startsWith('SW-')?'log-deck':''));
}
function appendRow(root,row,names,format,groups){
 if(!row)return null;
 if(row.type==='shot'){
  const el=document.createElement('div');el.className='combat-log-line log-attack combat-log-'+(row.hit?'hit':'miss');
  el.append(identity(row.actor,names),span(' → ','log-arrow'));
  if(row.target)el.append(identity(row.target,names));
  const outcome=document.createElement('div');outcome.className='log-outcome';
  outcome.append(iconElement(row.weapon.startsWith('LASER')?'laser':row.weapon.startsWith('PARTICLE')?'particle':'missile'),span(row.weapon,'log-weapon'),span(row.hit?'HIT':'MISS','log-result'));
  el.append(outcome);root.append(el);if(row.id!==undefined)groups.set(row.id,el);return el;
 }
 if(row.type==='damage'){
  const el=document.createElement('div');el.className='combat-log-line combat-log-damage log-impact';
  if(row.target)el.append(identity(row.target,names));
  for(const effect of row.effects){
   const item=document.createElement('div');item.className='log-effect';item.append(iconElement(effect.icon),span(effect.text,'log-effect-text'));el.append(item);
  }
  (groups.get(row.id)||root).append(el);return el;
 }
 const el=document.createElement('div');el.className='combat-log-line combat-log-'+row.tone;
 if(/^TURN \d+/.test(row.text))groups.clear();
 if(row.target)el.append(identity(row.target,names),document.createTextNode(' '));
 if(row.type==='notice'){el.classList.add('log-notice');el.append(iconElement(effectIcon(row.text)))}
 el.append(document.createTextNode(format(row.text)));root.append(el);return el;
}
export function compactCombatReport(lines,names={}){
 const entries=[],groups=new Map();
 for(const line of normalizeCombatLog(lines)){
  const row=compactLogRow(line);if(!row)continue;
  if(row.type==='shot'){
   const entry=[fighterLabel(row.actor,names)+' → '+fighterLabel(row.target,names)+' · '+row.weapon+' · '+(row.hit?'HIT':'MISS')];
   entries.push(entry);if(row.id!==undefined)groups.set(row.id,entry);
  }else if(row.type==='damage'){
   const detail=(row.target?fighterLabel(row.target,names)+' · ':'')+row.effects.map(e=>e.text).join(' · ');
   const group=groups.get(row.id);if(group)group.push('  '+detail);else entries.push([detail]);
  }else{
   if(/^TURN \d+/.test(row.text))groups.clear();
   entries.push([(row.target?fighterLabel(row.target,names)+' · ':'')+row.text]);
  }
 }
 return entries.flat().join('\n');
}
export function renderCombatLog(el,lines,format=line=>line,names={}){
 el.replaceChildren();const groups=new Map();
 for(const line of normalizeCombatLog(lines))appendRow(el,compactLogRow(line),names,format,groups);
}
export function createLiveLog(el,history,format=line=>line,turn=null,names={}){
 const active=document.createElement('div'),previous=document.createElement('div');
 active.className='live-combat-events';previous.className='previous-combat-events';
 const clean=normalizeCombatLog(history);
 const heading=turn!==null&&new RegExp('^TURN '+turn+'(?: / .+)?$').test(clean[0]||'');
 const marker=heading?clean.indexOf('MOVEMENT COMPLETE · PILOTS MUST DECLARE WEAPON TARGETS'):-1;
 const next=heading?clean.findIndex((line,i)=>i>0&&/^TURN \d+(?: \/ .+)?$/.test(line)):-1;
 const end=heading?(marker>=0&&(next<0||marker<next)?marker+1:next>=0?next:clean.length):0;
 renderCombatLog(active,clean.slice(0,end),format,names);
 renderCombatLog(previous,clean.slice(end),format,names);
 el.replaceChildren(active,previous);el.scrollTop=0;
 const groups=new Map();
 return beat=>{
  const line=appendRow(active,compactLogRow(beat.line),names,format,groups);
  if(!line)return;
  line.classList.add('live-combat-event');
  // When deferred damage is linked to an earlier shot, scroll back to that shot.
  el.scrollTop=Math.max(0,line.getBoundingClientRect().bottom-el.getBoundingClientRect().bottom+el.scrollTop+12);
 };
}
// Small original synthesized cues; browser autoplay policy requires a user gesture.
let audio;
export function unlockCombatAudio(){
 try{const Context=window.AudioContext||window.webkitAudioContext;if(!Context)return;
  audio ||= new Context();if(audio.state==='suspended')audio.resume().catch(()=>{});
 }catch{}
}
export function playCombatSound(shot){
 if(!audio||audio.state!=='running')return;
 try{
  const now=audio.currentTime;
  const tone=(start,length,from,to,type,volume)=>{
   const osc=audio.createOscillator(),gain=audio.createGain();osc.type=type;
   osc.frequency.setValueAtTime(from,start);osc.frequency.exponentialRampToValueAtTime(to,start+length);
   gain.gain.setValueAtTime(volume,start);gain.gain.exponentialRampToValueAtTime(.001,start+length);
   osc.connect(gain);gain.connect(audio.destination);osc.start(start);osc.stop(start+length);
  };
  tone(now,shot.kind==='missile'?.48:.19,shot.kind==='laser'?1350:shot.kind==='particle'?450:220,shot.kind==='laser'?240:65,'triangle',.08);
  if(shot.hit)tone(now+.42,.28,110,35,'sawtooth',.045);
 }catch{}
}
