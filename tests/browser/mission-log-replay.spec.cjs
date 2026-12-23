const {test,expect}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../online-battle.js'),'utf8');
const openFiringLog=source.slice(source.indexOf('function openFiringLog(){'),source.indexOf('function stopFireReplay(){'));
for(const viewport of [{width:390,height:844},{width:1280,height:900}]){
 test('firing log progressively shows weapon hits and linked red damage at '+viewport.width+'px',async({page})=>{
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
  await page.setViewportSize(viewport);
  await page.goto('/online-battle.html',{waitUntil:'domcontentloaded'});
  await page.evaluate(async code=>{
   const {runFirePlayback,createLiveLog,renderCombatLog}=await import('/combat-playback.js');
   const $=id=>document.getElementById(id);
   $('fireControlSection').open=true;
   new Function('$',code+';openFiringLog();')($);
   const before={log:['PREVIOUS TURN']},after={lastVolley:{events:['TURN 1','GS-01 LASER 2D6 4+4=8 VS 5: HIT [fire:host>guest#1]','DF-01 DAMAGE RED 3 WHITE 2','DF-01 DAMAGE RESULT: FUSELAGE 0 → 3 [impact:1]'],shots:[{eventIndex:1,kind:'laser',hit:true}]},log:['TURN 1','GS-01 LASER 2D6 4+4=8 VS 5: HIT [fire:host>guest#1]','DF-01 DAMAGE RED 3 WHITE 2','DF-01 DAMAGE RESULT: FUSELAGE 0 → 3 [impact:1]','PREVIOUS TURN']};
   const append=createLiveLog($('log'),before.log);const queue=[];
   window.nextMissionLogBeat=()=>queue.shift()();
   runFirePlayback({before,after,onEvent:append,onComplete:()=>renderCombatLog($('log'),after.log),schedule:fn=>{queue.push(fn);return queue.length},unschedule:()=>{}});
  },openFiringLog);
  await expect(page.locator('#fireControlSection')).not.toHaveAttribute('open','');
  await expect(page.locator('#missionLogSection')).toHaveAttribute('open','');
  await expect(page.locator('#log')).toBeVisible();
  await expect(page.locator('#moveSubmit')).toBeDisabled();
  await expect(page.locator('#log')).not.toContainText('DAMAGE RESULT');
  await page.evaluate(()=>window.nextMissionLogBeat());
  await page.evaluate(()=>window.nextMissionLogBeat());
  await expect(page.locator('#log .combat-log-hit')).toContainText('HIT');
  await expect(page.locator('#log')).not.toContainText('4+4=8');
  await expect(page.locator('#log')).not.toContainText('DAMAGE RED');
  await page.evaluate(()=>window.nextMissionLogBeat());
  await expect(page.locator('#log .combat-log-hit .combat-log-damage')).toContainText('HULL 0 → 3');
  await page.evaluate(()=>window.nextMissionLogBeat());
  await expect(page.locator('#log .combat-log-damage').last()).toContainText('HULL 0 → 3');
  await expect(page.locator('#log .combat-log-damage').last()).toHaveCSS('color','rgb(255, 208, 217)');
  const order=await page.evaluate(()=>!!(document.getElementById('missionLogSection').compareDocumentPosition(document.getElementById('shipStatusSection'))&Node.DOCUMENT_POSITION_FOLLOWING));
  expect(order).toBe(true);
 });
}
