const {test,expect}=require('@playwright/test');
async function mountTutorial(page,scenario='duel'){
 await page.route(/^https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
 await page.goto('/online-battle.html',{waitUntil:'domcontentloaded'});
 await page.evaluate(async scenario=>{
  const {createPilotTutorial}=await import('/pilot-tutorial.js');
  window.tutorial=createPilotTutorial({dialog:document.querySelector('#helpDialog'),helpButton:document.querySelector('#help'),getScenario:()=>scenario});
  window.tutorial.offer();
 },scenario);
}
test('mobile tutorial is navigable, skippable and remembers the opt-out across visits',async({page})=>{
 await page.setViewportSize({width:360,height:640});
 await mountTutorial(page,'doubles');
 const dialog=page.locator('#helpDialog');
 await expect(dialog).toBeVisible();
 await expect(page.locator('#tutorialTitle')).toContainText('New to Vector Command');
 await page.locator('#tutorialStart').click();
 await expect(page.locator('#tutorialProgress')).toHaveText('STEP 1 OF 7');
 await expect(page.locator('#tutorialBody')).toContainText('two Deck Fighters');
 await expect(page.locator('#tutorialBack')).toBeDisabled();
 await page.locator('#tutorialNext').click();
 await expect(page.locator('#tutorialTitle')).toHaveText('Read the tactical map');
 await page.locator('#tutorialBack').click();
 await expect(page.locator('#tutorialProgress')).toHaveText('STEP 1 OF 7');
 for(let i=2;i<=7;i++){
  await page.locator('#tutorialNext').click();
  await expect(page.locator('#tutorialProgress')).toHaveText('STEP '+i+' OF 7');
  const rect=await dialog.boundingBox();
  expect(rect.x).toBeGreaterThanOrEqual(0);expect(rect.x+rect.width).toBeLessThanOrEqual(360);
  expect(rect.y+rect.height).toBeLessThanOrEqual(640);
  await expect(page.locator('#tutorialNext')).toBeVisible();
 }
 await page.locator('#tutorialNext').click();
 await expect(dialog).toBeHidden();
 await mountTutorial(page);
 await expect(dialog).toBeVisible(); // no permanent opt-out yet
 await page.locator('#tutorialNeverAsk').check();
 await page.locator('#tutorialSkip').click();
 await mountTutorial(page);
 await expect(dialog).toBeHidden();
 await page.evaluate(()=>document.querySelector('#help').click());
 await expect(dialog).toBeVisible();
 await expect(page.locator('#tutorialProgress')).toHaveText('STEP 1 OF 7');
 await page.locator('#tutorialSkip').click();
 await expect(dialog).toBeHidden();
});
