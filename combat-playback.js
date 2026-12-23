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
 if(beat.shot)return 1500;
 if(/DAMAGE|INJURY|DESTROY|EXPLODE|KILLED|RESTRICTION|BATTLE OVER|LIFE SUPPORT/i.test(beat.line))return 1200;
 return 750;
}
export function runFirePlayback({before,after,onEvent,onComplete,schedule=setTimeout,unschedule=clearTimeout}){
 const beats=firePlaybackEvents(before,after);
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
  return /\bMISS\s*$/.test(line)?'miss':'hit';
 if(/DAMAGE|CREW HIT|INJURY|WOUND|KILLED|UNCONSCIOUS|DESTROY|EXPLODE|LIFE SUPPORT|MISSILE BLAST|COLLISION|RESTRICTION|STABILIZER DIE|LEFT STARFIELD|OFFLINE/i.test(line))return 'damage';
 if(/BATTLE OVER|\bTURN \d+\b|RECHARGE|DEATH BLOSSOM/i.test(line))return 'phase';
 return 'normal';
}
function logLine(line,format){
 const row=document.createElement('div');row.className='combat-log-line combat-log-'+combatLogTone(line);
 row.textContent=format(line);return row;
}
export function renderCombatLog(el,lines,format=line=>line){
 el.replaceChildren(...normalizeCombatLog(lines).map(line=>logLine(line,format)));
}
export function createLiveLog(el,history,format=line=>line,turn=null){
 const active=document.createElement('div'),previous=document.createElement('div');
 active.className='live-combat-events';previous.className='previous-combat-events';
 const clean=normalizeCombatLog(history);
 const heading=turn!==null&&new RegExp('^TURN '+turn+'(?: / .+)?$').test(clean[0]||'');
 const marker=heading?clean.indexOf('MOVEMENT COMPLETE · PILOTS MUST DECLARE WEAPON TARGETS'):-1;
 const next=heading?clean.findIndex((line,i)=>i>0&&/^TURN \d+(?: \/ .+)?$/.test(line)):-1;
 const end=heading?(marker>=0&&(next<0||marker<next)?marker+1:next>=0?next:clean.length):0;
 renderCombatLog(active,clean.slice(0,end),format);
 renderCombatLog(previous,clean.slice(end),format);
 el.replaceChildren(active,previous);el.scrollTop=0;
 return beat=>{
  const line=logLine(beat.line,format);line.classList.add('live-combat-event');active.append(line);
  // Follow the latest resolved line inside the log, never scroll the page.
  el.scrollTop=Math.max(0,active.offsetHeight-el.clientHeight+24);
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
