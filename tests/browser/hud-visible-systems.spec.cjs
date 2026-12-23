const {test,expect}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../online-battle.js'),'utf8');
const core=source.slice(source.indexOf('const dirs='),source.indexOf('let visualEffects=null;'));
const hud=source.slice(source.indexOf('const hudPaths='),source.indexOf('function render(){'));
test('mobile tactical cards expose all damage systems as red, visible icons',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
 await page.goto('/online-battle.html',{waitUntil:'domcontentloaded'});
 await page.evaluate(async({core,hud})=>{
  const {hudPaths}=await import('/combat-playback.js');
  const run=new Function('document','sharedHudPaths',`
   const structuredClone=x=>JSON.parse(JSON.stringify(x));
   const escapeHtml=x=>String(x).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
   const $=id=>document.getElementById(id);
   let state=null,role='host',inspectedSide=null,pilotNames={host:'Ace',host2:'Wingman',guest:'Bandit',guest2:'Viper'};
   ${core}
   ${hud}
   state=initialDoubles(false,1984);
   state.ships.host.engine=3;state.ships.host.hull=2;state.ships.host.laserLoss=1;
   state.ships.host.restrict='noL';state.ships.host.pilot=2;state.ships.host.nextHalf=1;
   state.ships.guest.particleLost=true;state.ships.guest.aim=2;state.ships.guest.unconsciousPilot=1;
   updateHudVessels();
  `);
  run(document,hudPaths);
 },{core,hud});
 const own=page.locator('.hud-own');
 await expect(own.locator('.hud-group')).toHaveCount(4);
 await expect(own.locator('.hud-card-details')).toHaveCount(0);
 for(const name of ['ENGINE','STEERING','LASERS','PILOT','NEXT TURN'])
  await expect(own.locator('.hud-tile.damaged,.hud-tile.offline').filter({has:page.locator('span', {hasText:name})}).first()).toBeVisible();
 const engine=own.locator('.hud-tile').filter({has:page.locator('span',{hasText:'ENGINE'})}).first();
 const color=await engine.evaluate(el=>getComputedStyle(el).color);
 expect(color).toBe('rgb(255, 141, 154)');
 const selector=page.locator('#hudShipSelect');
 await expect(selector.locator('option')).toHaveCount(3);
 await selector.selectOption('host2');
 await expect(page.locator('.hud-inspected .hud-vessel.friendly')).toBeVisible();
 await selector.selectOption('guest');
 await expect(page.locator('.hud-inspected .hud-vessel.enemy')).toBeVisible();
 await expect(page.locator('.hud-inspected .hud-tile.offline').filter({hasText:'PARTICLE'})).toBeVisible();
});
