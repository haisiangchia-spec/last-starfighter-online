const {test,expect}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const gameSource=fs.readFileSync(path.join(__dirname,'../../online-battle.js'),'utf8');
const core=gameSource.slice(gameSource.indexOf('const dirs='),gameSource.indexOf('let visualEffects=null;'));
const drawSource=gameSource.slice(gameSource.indexOf('let visualEffects=null;'),gameSource.indexOf('function animateTurn('));
const guideSource=gameSource.slice(gameSource.indexOf('function movementWarnings(ship)'),gameSource.indexOf('function renderTargetChoices(){'));

test('mobile Flight Command preserves an inspectable vector during Fire Control',async({page})=>{
 await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
 await page.setViewportSize({width:390,height:844});
 await page.goto('/online-battle.html',{waitUntil:'domcontentloaded'});
 await expect(page.locator('#flightCommandPanel')).toBeVisible();
 await expect(page.locator('#fireControlSection')).toHaveAttribute('open','');
 await expect(page.locator('#arcSettings')).toBeVisible();
 const result=await page.evaluate(({core,guideSource})=>{
  const program=`
   const structuredClone=x=>JSON.parse(JSON.stringify(x));
   const $=id=>document.getElementById(id);
   let role='host',state=null,locked=false, pilotNames={host:'Browser Test'};
   ${core}
   ${guideSource}
   state=initial(false,531);
   state.phase='targeting';state.turn=1;state.log=[];
   state.movementOrders={host:{plan:'FF',arc:0}};
   state.ships.host.q=8;state.ships.host.r=6;
   $('plan').value=state.movementOrders.host.plan;
   renderPhaseGuide();
   return {
    flightClosed:!$('flightCommandPanel').open,
    fireOpen:$('fireControlSection').open,
    flightBodyPresent:!$('movementControls').hidden,
    plannedVector:$('plan').value,
    inputReadOnly:$('plan').readOnly,
    moveCount:$('allowedMoves').textContent
   };
  `;
  return new Function('document',program)(document);
 },{core,guideSource});
 expect(result.flightClosed).toBe(true);
 expect(result.fireOpen).toBe(true);
 expect(result.flightBodyPresent).toBe(true);
 expect(result.plannedVector).toBe('FF');
 expect(result.inputReadOnly).toBe(true);
 await page.locator('#flightCommandPanel > summary').click();
 await expect(page.locator('#movementControls')).toBeVisible();
 await expect(page.locator('#plan')).toHaveValue('FF');
});

test('targeting hex highlight draws over resolved fighter, not predicted second movement',async({page})=>{
 await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
 await page.setViewportSize({width:390,height:844});
 await page.goto('/online-battle.html',{waitUntil:'domcontentloaded'});
 const result=await page.evaluate(({core,drawSource})=>{
  const program=`
   const structuredClone=x=>JSON.parse(JSON.stringify(x));
   const $=id=>document.getElementById(id);
   let state=null,role='host',mapZoom=1.45,showTacticalArcs=false;
   ${core}
   ${drawSource}
   state=initial(false,531);
   state.phase='targeting';state.turn=1;state.log=[];
   state.asteroids=[];state.movementOrders={host:{plan:'FF',arc:0}};
   state.ships.host.q=8;state.ships.host.r=6;state.ships.host.d=0;
   $('plan').value='FF';
   draw();
   const canvas=$('map'),ctx=canvas.getContext('2d');
   const R=Math.max(8,Math.min((canvas.width-36)/(Math.sqrt(3)*(NQ+NR/2)),(canvas.height-32)/(1.5*NR+.5)))*mapZoom;
   const OX=canvas.width/2-Math.sqrt(3)*(NQ/2+NR/4)*R;
   const OY=canvas.height/2-1.5*(NR-1)/2*R;
   const brightCorners=(q,r)=>{
    const x=OX+R*Math.sqrt(3)*(q+r/2),y=OY+R*1.5*r;
    let count=0;
    for(let vertex=0;vertex<6;vertex++){
     const angle=Math.PI/3*vertex+Math.PI/6;
     const cx=Math.round(x+R*.97*Math.cos(angle)),cy=Math.round(y+R*.97*Math.sin(angle));
     for(let dx=-3;dx<=3;dx++)for(let dy=-3;dy<=3;dy++){
      const rgba=ctx.getImageData(cx+dx,cy+dy,1,1).data;
      if(rgba[0]>=90&&rgba[0]<=165&&rgba[1]>=205&&rgba[2]>=155)count++;
     }
    }
    return count;
   };
   return {actual:brightCorners(8,6),wrong:brightCorners(10,6)};
  `;
  return new Function('document',program)(document);
 },{core,drawSource});
 expect(result.actual).toBeGreaterThan(4);
 expect(result.wrong).toBeLessThan(result.actual);
});
