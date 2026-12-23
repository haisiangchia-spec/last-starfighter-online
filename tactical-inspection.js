// Shared targeting labels and canvas hex inspection for local and online play.
export function defaultWeaponTarget(kind,options){
 if(kind!=='missile')return options[0]?.id||'none';
 const enemies=options.filter(target=>!target.id.startsWith('asteroid:'));
 enemies.sort((a,b)=>a.range-b.range||a.toHit-b.toHit||a.id.localeCompare(b.id));
 return enemies[0]?.id||'none';
}
export function fighterId(id){
 return ({host:'GS-01',host2:'GS-02',guest:'DF-01',guest2:'DF-02'})[id]||String(id).toUpperCase();
}
export function targetDescription(battle,id){
 if(id.startsWith('asteroid:'))return 'CLEAR ASTEROID '+id.slice(9);
 const ship=battle?.fleet?.[id]||battle?.ships?.[id];
 return fighterId(id)+(ship?' · HEX '+ship.q+','+ship.r:'');
}
export function canvasCoordinates(canvas,clientX,clientY){
 const rect=canvas.getBoundingClientRect();
 const scale=Math.min(rect.width/canvas.width,rect.height/canvas.height);
 if(!(scale>0))return null;
 const x=(clientX-rect.left-(rect.width-canvas.width*scale)/2)/scale;
 const y=(clientY-rect.top-(rect.height-canvas.height*scale)/2)/scale;
 return x>=0&&y>=0&&x<=canvas.width&&y<=canvas.height?{x,y}:null;
}
export function hexAtClientPoint(canvas,clientX,clientY,{R,ox,oy,nq,nr}){
 const p=canvasCoordinates(canvas,clientX,clientY);
 if(!p||!(R>0))return null;
 // Axial coordinates of the pointy-top hex grid. Cube-round to the
 // actual hex, including diagonal edges; do not inspect letterbox margins.
 const r=(p.y-oy)/(1.5*R),q=(p.x-ox)/(Math.sqrt(3)*R)-r/2,z=-q-r;
 let Q=Math.round(q),S=Math.round(r),Z=Math.round(z);
 const dq=Math.abs(Q-q),dr=Math.abs(S-r),dz=Math.abs(Z-z);
 if(dq>dr&&dq>dz)Q=-S-Z;else if(dr>dz)S=-Q-Z;
 if(Q<0||Q>=nq||S<0||S>=nr)return null;
 return {q:Q||0,r:S||0};
}
export function hexContents(battle,hex,rocks){
 if(!battle||!hex)return [];
 const {q,r}=hex,entries=[];
 const ships=Object.entries(battle.ships||{}).filter(([id])=>battle.scenario!=='swarm'||id!=='guest');
 if(battle.scenario==='swarm')ships.push(...Object.entries(battle.fleet||{}));
 for(const [id,ship] of ships)if(!ship.dead&&ship.q===q&&ship.r===r)entries.push(fighterId(id));
 if(rocks.has(q+','+r))entries.push('ASTEROID');
 return entries.length?entries:['EMPTY HEX'];
}
export function attachHexInspector({canvas,dialog,geometry,battle,rocksFor}){
 const title=dialog.querySelector('.hex-inspect-title'),contents=dialog.querySelector('.hex-inspect-contents'),closeButton=dialog.querySelector('.hex-inspect-close');
 let timer=null,press=null,mode=null,suppressUntil=0;
 const clearTimer=()=>{if(timer!==null)clearTimeout(timer);timer=null};
 const close=()=>{if(dialog.open)dialog.close();mode=null};
 function show(x,y,kind){
  const current=battle();if(!current){if(mode==='hover')close();return false}
  const hex=hexAtClientPoint(canvas,x,y,geometry());
  if(!hex){if(mode==='hover')close();return false}
  if(mode==='touch'&&kind==='hover')return false;
  const key=hex.q+','+hex.r;
  // Refresh contents on each hover because a fighter can move into this hex.
  title.textContent='HEX '+key;contents.textContent=hexContents(current,hex,rocksFor(current)).join(' · ');
  if(kind==='touch'){
   if(dialog.open)close();
   dialog.classList.remove('hex-hover');dialog.style.left='';dialog.style.top='';dialog.showModal();mode='touch';closeButton.focus();
  }else{
   if(!dialog.open){dialog.classList.add('hex-hover');dialog.open=true;mode='hover'}
   const width=dialog.offsetWidth,height=dialog.offsetHeight;
   dialog.style.left=Math.max(8,Math.min(x+14,window.innerWidth-width-8))+'px';
   dialog.style.top=Math.max(8,Math.min(y+14,window.innerHeight-height-8))+'px';
  }
  return true;
 }
 canvas.addEventListener('pointerdown',event=>{
  if(event.pointerType==='mouse'){if(mode==='hover')close();return}
  if(!event.isPrimary)return;
  clearTimer();press={id:event.pointerId,x:event.clientX,y:event.clientY};
  timer=setTimeout(()=>{
   timer=null;if(!press)return;
   if(show(press.x,press.y,'touch'))suppressUntil=Date.now()+1200;
  },500);
 });
 canvas.addEventListener('pointermove',event=>{
  if(event.pointerType==='mouse'){
   if(!event.buttons&&mode!=='touch')show(event.clientX,event.clientY,'hover');
   return;
  }
  if(press&&press.id===event.pointerId&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>10){clearTimer();press=null}
 });
 const cancelPress=event=>{if(press&&event.pointerId===press.id){clearTimer();press=null}};
 canvas.addEventListener('pointerup',cancelPress);
 canvas.addEventListener('pointercancel',cancelPress);
 canvas.addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'&&mode==='hover')close();else cancelPress(event)});
 canvas.addEventListener('contextmenu',event=>{if(press||mode==='touch')event.preventDefault()});
 canvas.addEventListener('click',event=>{if(mode==='touch'||Date.now()<suppressUntil){event.preventDefault();event.stopImmediatePropagation()}},true);
 closeButton.addEventListener('click',()=>close());
 dialog.addEventListener('cancel',()=>{mode=null});
 dialog.addEventListener('close',()=>{if(dialog.open)return;mode=null;dialog.classList.remove('hex-hover');dialog.style.left='';dialog.style.top=''});
 dialog.addEventListener('click',event=>{if(event.target===dialog)close()});
 window.addEventListener('scroll',()=>{if(mode==='hover')close();if(press){clearTimer();press=null}},{passive:true});
 window.addEventListener('resize',()=>{if(mode==='hover')close()});
 return {close};
}
