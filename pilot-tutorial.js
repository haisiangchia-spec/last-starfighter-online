// The tutorial describes the current room-based game (human and CPU pilots).
export const TUTORIAL_PREFERENCE='starfighter.tutorial.suppress.v1';
export function getTutorialPages(scenario='duel'){
 return [
  {title:'Your mission',lead:scenario==='doubles'?'Two Gunstars face two Deck Fighters. Coordinate with your wingman.':'A Gunstar faces a Deck Fighter in a tactical duel.',
   points:[['Objective','Outfight the opposing team. Destroy its fighters or eliminate its pilots.'],['Pilots','Every ship has a callsign and a fighter ID. A room can contain human or automated computer pilots; computer pilots submit their own orders.'],['Turn sequence','Plan movement and laser arcs → commit → assign weapon targets → lock targets → resolve fire and damage.']]},
  {title:'Read the tactical map',lead:'Use the hex grid to judge distance, facing and lines of fire.',
   points:[['Status above the map','Shows the current turn, phase, your fighter and its power, hull and missiles. It also shows whether your opponents have locked orders.'],['Inspect a hex','Hover with a mouse or long-press on touch to identify its coordinates, fighter or asteroid. Tap a fighter to inspect it.'],['Map tools','Show or hide firing arcs, zoom and center the map. Gunstars are cyan; Deck Fighters are red, whichever side you play. Your own fighter is outlined on the grid. Asteroids can obstruct shots or cause collisions.']]},
  {title:'Plot your vector',lead:'Flight Command previews your planned route before you commit.',
   points:[['FWD','Move one hex straight ahead.'],['LEFT / RIGHT','Move one hex forward, then rotate 60° in the chosen direction. A turn is also a movement step.'],['Limits','An undamaged fighter can move up to five hexes and turn up to three times. Damage can reduce these limits or constrain steering and speed.'],['Commit Movement','Undo removes the last step. Hold clears the vector. Once you commit, your orders are sealed and movement resolves when all pilots are ready. Avoid flying off the map.']]},
  {title:'Choose weapon arcs',lead:'Fire Control is open during movement so you can set arcs before locking your vector.',
   points:[['Gunstar • two lasers','Both laser mounts share one selected arc: forward, port, starboard or aft.'],['Deck Fighter • three lasers','L1 can face forward or port; L2 forward or starboard; L3 is fixed aft.'],['Other weapons','The particle cannon and photon missile use the forward arc. Set your facing and arcs to bring the intended target into range. Arcs lock with movement; targets are declared later.']]},
  {title:'Declare targets and fire',lead:'After movement, select your weapons and assign legal targets in Fire Control.',
   points:[['Lasers','Range 10 hexes · base target 3. Multiple surviving laser mounts can fire.'],['Particle cannon','Range 9 hexes · base target 4.'],['Photon missile','Range 8 hexes · base target 5. Missiles are limited; blast can affect all fighters within one hex, including friendlies. An asteroid-hex hit affects its occupants only.'],['Lock Weapon Targets','The engine rolls two dice against the modified target number, accounting for range, targeting damage, target movement and obstacles. Higher rolls are better. All ordinary shots resolve before damage is applied. Choose hold fire for weapons without a useful target.']]},
  {title:'Manage your power',lead:'Power is shown above the map and in Ship Status; the normal maximum is 20.',
   points:[['Active turn','Moving and/or firing normally costs one power point for the entire turn, not one per shot.'],['Recharge +5 power','Hold position and fire no weapons to recover up to five power, capped at 20. Select Recharge rather than just leaving weapons unchecked.'],['Damage','Power and weapon systems can be damaged in combat. At zero power, weapons cannot fire. Damaged systems may reduce how many weapon groups can fire.']]},
  {title:'Read the mission log and ship status',lead:'Use the results of each turn to plan your next move.',
   points:[['Mission Log','Opens during fire resolution. Hits display the weapon, attacker and target callsigns, with damage grouped underneath; misses are subdued. The map animations and sound continue.'],['Ship Status','Inspect your own or another fighter using the ship selector. Red icons identify damaged or disabled systems; read the movement limits, arcs, crew, power and restrictions.'],['Next turn','Apply the new restrictions when planning. Use Map Tools → Rules / Tutorial whenever you want to review these instructions.']]}
 ];
}
export function createPilotTutorial({dialog,helpButton,getScenario=()=> 'duel',storage}){
 const el=id=>dialog.querySelector('#'+id);
 const body=el('tutorialBody'),title=el('tutorialTitle'),progress=el('tutorialProgress'),actions=el('tutorialActions'),pref=el('tutorialPreference'),checkbox=el('tutorialNeverAsk');
 const back=el('tutorialBack'),next=el('tutorialNext'),skip=el('tutorialSkip'),start=el('tutorialStart');
 let offered=false,mode='closed',page=0,pages=[];
 function readSuppressed(){try{return (storage??globalThis.localStorage).getItem(TUTORIAL_PREFERENCE)==='1'}catch{return false}}
 function savePreference(){if(checkbox.checked){try{(storage??globalThis.localStorage).setItem(TUTORIAL_PREFERENCE,'1')}catch{}}}
 function focusButton(btn){if(dialog.open)btn.focus({preventScroll:true})}
 function showDialog(){if(!dialog.open)dialog.showModal()}
 function close(){savePreference();if(dialog.open)dialog.close();mode='closed'}
 function render(){
  const prompt=mode==='prompt';
  pref.hidden=!prompt;start.hidden=!prompt;back.hidden=prompt;next.hidden=prompt;progress.hidden=prompt;
  skip.textContent=prompt?'SKIP':'EXIT TUTORIAL';
  if(prompt){
   title.textContent='New to Vector Command?';
   body.innerHTML='<p>Would you like a short briefing on the rules, tactical map and controls before you begin?</p><p class="tutorial-muted">You can skip this now and reopen the tutorial at any time from Map Tools → Rules / Tutorial.</p>';
  }else{
   const current=pages[page];title.textContent=current.title;progress.textContent='STEP '+(page+1)+' OF '+pages.length;
   body.replaceChildren();
   const lead=document.createElement('p');lead.className='tutorial-lead';lead.textContent=current.lead;body.append(lead);
   const list=document.createElement('dl');list.className='tutorial-points';
   for(const [label,description] of current.points){
    const term=document.createElement('dt');term.textContent=label;const desc=document.createElement('dd');desc.textContent=description;list.append(term,desc)
   }
   body.append(list);
   back.disabled=page===0;next.textContent=page===pages.length-1?'FINISH':'NEXT →';
  }
  body.scrollTop=0;
  actions.classList.toggle('tutorial-prompt-actions',prompt);
 }
 function openTutorial(){
  savePreference();mode='tutorial';pages=getTutorialPages(getScenario());page=0;render();showDialog();focusButton(next);
 }
 start.addEventListener('click',openTutorial);
 next.addEventListener('click',()=>{if(page===pages.length-1){close();return}page++;render();focusButton(next)});
 back.addEventListener('click',()=>{if(page===0)return;page--;render();focusButton(back.disabled?next:back)});
 skip.addEventListener('click',close);
 dialog.addEventListener('cancel',()=>{savePreference();mode='closed'});
 dialog.addEventListener('close',()=>{mode='closed';checkbox.checked=false});
 helpButton.addEventListener('click',()=>{checkbox.checked=false;openTutorial()});
 return {
  offer(){
   if(offered)return false;offered=true;
   if(readSuppressed())return false;
   checkbox.checked=false;mode='prompt';render();showDialog();focusButton(start);return true;
  },
  open:openTutorial
 };
}
