const {test,expect}=require('@playwright/test');
async function localHexCenter(page,q,r){
 return page.locator('#map').evaluate((canvas,{q,r})=>{
  const w=canvas.width,h=canvas.height,R=Math.min((w-50)/(Math.sqrt(3)*(19+13/2)),(h-50)/(1.5*13+.5));
  const ox=w/2-Math.sqrt(3)*(19/2+13/4)*R,oy=h/2-1.5*(13-1)/2*R;
  const rect=canvas.getBoundingClientRect(),scale=Math.min(rect.width/w,rect.height/h);
  return {x:rect.left+(rect.width-w*scale)/2+(ox+Math.sqrt(3)*(q+r/2)*R)*scale,y:rect.top+(rect.height-h*scale)/2+(oy+1.5*r*R)*scale};
 },{q,r});
}
test('desktop hover reveals hex and fighter without blocking ordinary ship inspection',async({page})=>{
 await page.setViewportSize({width:1280,height:900});
 await page.goto('/local-battle.html?scenario=duel&asteroids=off&seed=1984');
 await expect(page.locator('#identity')).toContainText('LOCAL AI');
 await page.locator('#map').scrollIntoViewIfNeeded();
 const {q,r}=await page.evaluate(()=>window.__localBattleTest.state().ships.host);
 const p=await localHexCenter(page,q,r);
 await page.mouse.move(p.x,p.y);
 const modal=page.locator('#hexInspectDialog');
 await expect(modal).toBeVisible();
 await expect(modal.locator('.hex-inspect-title')).toHaveText('HEX '+q+','+r);
 await expect(modal.locator('.hex-inspect-contents')).toHaveText('GS-01');
 await page.mouse.click(p.x,p.y);
 await expect(page.locator('#inspectDialog')).toBeVisible();
 await page.locator('#closeInspect').click();
 await page.mouse.move(1,1);
 await expect(modal).toBeHidden();
});
test('mobile long press opens asteroid hex dialog and allows dismissal; a drag cancels inspection',async({browser})=>{
 const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
 const page=await context.newPage();
 await page.goto('/local-battle.html?scenario=duel&asteroids=on&seed=1984');
 await expect(page.locator('#identity')).toContainText('LOCAL AI');
 await page.locator('#map').scrollIntoViewIfNeeded();
 const hex=await page.evaluate(()=>window.__localBattleTest.state().asteroids.map(p=>typeof p==='string'?p.split(',').map(Number):Array.isArray(p)?p:[p.q,p.r]).find(([q,r])=>q>=3&&q<=15&&r>=2&&r<=10));
 expect(hex).toBeTruthy();
 const [q,r]=hex,p=await localHexCenter(page,q,r),canvas=page.locator('#map'),modal=page.locator('#hexInspectDialog');
 await canvas.dispatchEvent('pointerdown',{pointerId:1,pointerType:'touch',isPrimary:true,clientX:p.x,clientY:p.y});
 await canvas.dispatchEvent('pointermove',{pointerId:1,pointerType:'touch',isPrimary:true,clientX:p.x+25,clientY:p.y});
 await page.waitForTimeout(600);
 await expect(modal).toBeHidden();
 await canvas.dispatchEvent('pointerdown',{pointerId:2,pointerType:'touch',isPrimary:true,clientX:p.x,clientY:p.y});
 await expect(modal).toBeVisible();
 await expect(modal.locator('.hex-inspect-title')).toHaveText('HEX '+q+','+r);
 await expect(modal.locator('.hex-inspect-contents')).toContainText('ASTEROID');
 await canvas.dispatchEvent('pointerup',{pointerId:2,pointerType:'touch',isPrimary:true,clientX:p.x,clientY:p.y});
 await modal.locator('.hex-inspect-close').click();
 await expect(modal).toBeHidden();
 await context.close();
});
