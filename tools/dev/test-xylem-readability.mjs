import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

test('phone navigation announces selection, keeps focus during refresh, and follows hash', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 320, height: 800 }, hasTouch: true });
  const state = { ok: true, allmind: 'test', pack: { version: '1', rollback: [], modules: [
    {id:'text',name:'텍스트',panel:'test.panel.js'}, {id:'draw',name:'추첨',panel:'test.panel.js'}
  ] }, overlays: {draw:1} };
  await page.route('**/*', async route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/xylem/state') return route.fulfill({json:state});
    if (p === '/api/xylem/events') return route.fulfill({status:200,contentType:'text/event-stream',body:''});
    if (p === '/xylem/test.panel.js') return route.fulfill({contentType:'text/javascript',body:'export function mount(el){el.innerHTML="<input id=dirty>"}'});
    if (p.startsWith('/xylem/')) { try { return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html',body:await readFile('public'+p)}); } catch {} }
    return route.fulfill({status:404,body:''});
  });
  try {
    await page.goto('http://test.local/xylem/index.html#draw');
    const draw = page.locator('[data-id=draw]'); await draw.waitFor();
    assert.equal(await draw.getAttribute('aria-current'), 'page');
    assert.match(await draw.innerText(), /연결/);
    await draw.focus(); await page.waitForTimeout(2200);
    assert.equal(await draw.evaluate(el => document.activeElement === el), true);
    await page.locator('#dirty').fill('preserved');
    await page.waitForTimeout(2200);
    assert.equal(await page.locator('#dirty').inputValue(), 'preserved');
    await page.evaluate(() => location.hash = '#text');
    await page.waitForFunction(() => document.querySelector('[data-id=text]').getAttribute('aria-current') === 'page');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await browser.close(); }
});

test('isolated draw and poker reflow captures', async () => {
  const fs = await import('node:fs/promises');
  const { execFileSync } = await import('node:child_process');
  const browser = await chromium.launch();
  const draw = { phase:'ready', now:Date.now(), settings:{style:'sortie',mode:'keyword',keyword:'!참여',recentMin:10,entrySec:60,winners:1,chatSec:30,skipPast:'none',tts:{on:false,announce:false,volume:50,maxLen:60,voice:''}}, tts:{real:true}, entrants:[{uid:'1',nick:'시청자 하나'}], count:1,eligible:1,winnerList:[],chatLines:[],rejected:{subs:0,past:0,staff:0},past:[],pastCount:0 };
  const state = {ok:true,allmind:'test',pack:{version:'1',rollback:[],modules:[{id:'draw',name:'추첨',panel:'draw.panel.js'},{id:'poker',name:'포커',panel:'poker.panel.js'}]},overlays:{draw:1,poker:1},draw};
  const poker = { settings:{betting:'fixed',maxRaises:4,stack:100,sb:1,bb:2,voteSec:20,hands:10,fallback:'passive',endMode:'either',reward:'none',rewardText:'',rewardSound:'',felt:'burgundy',sound:{on:false,volume:35}},view:{phase:'playing',handNo:1,hands:10,street:'flop',me:['As','Kh'],board:['2c','3d','4s'],pot:10,stacks:{stan:90,team:90},bets:{},legal:{actions:['check','fold']}},presets:{}};
  try {
    for (const id of ['draw','poker']) for (const width of [320,390,768,1024,1280]) {
      const page = await browser.newPage({viewport:{width,height:900},hasTouch:true});
      await page.route('**/*',async route => {
        const p = new URL(route.request().url()).pathname;
        if(p==='/embed') return route.fulfill({contentType:'text/html',body:'<iframe style="width:600px;height:850px;border:0" src="/xylem/index.html?embed=1#'+id+'"></iframe>'});
        if(p==='/api/xylem/state') return route.fulfill({json:state});
        if(p==='/api/poker/stan') return route.fulfill({json:{ok:true,poker}});
        if(p.endsWith('events')) return route.fulfill({contentType:'text/event-stream',body:''});
        if(p==='/api/draw/voices') return route.fulfill({json:{ok:true,real:false}});
        if(p.startsWith('/xylem/')) { try { return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html',body:process.env.XYLEM_BASELINE ? execFileSync('git', ['show', '12ec7ef30c861db07f893657f709fe21719c5986:public'+p]) : await fs.readFile('public'+p)}); } catch {} }
        return route.fulfill({status:404,body:''});
      });
      await page.goto(`http://test.local/xylem/index.html#${id}`);
      await page.waitForSelector(id==='draw'?'#dwCtl button':'#pkTable .pk-card');
      if (!process.env.XYLEM_BASELINE && id === 'poker') {
        assert.equal(await page.locator('#pkLinkRow').isVisible(), false);
        assert.ok(await page.locator('#pkTable').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#pkUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)));
        assert.ok(await page.locator('#pkStart').evaluate(el => el.getBoundingClientRect().height >= 44));
        await page.locator('#pkUrl').fill('https://example.test');
        await page.setViewportSize({width: width + 1, height:900});
        assert.equal(await page.locator('#pkUrl').inputValue(), 'https://example.test');
      } else if (!process.env.XYLEM_BASELINE) {
        assert.ok(await page.locator('#dwEnts').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#dwUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)));
      }
      if(process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/${id}-${width}.png`,fullPage:true});
      if (!process.env.XYLEM_BASELINE) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${id} overflows at ${width}`);
      if (width === 1280 && !process.env.XYLEM_BASELINE) {
        await page.goto('http://test.local/embed');
        const frame = page.frameLocator('iframe');
        await frame.locator(id === 'draw' ? '#dwCtl button' : '#pkTable .pk-card').first().waitFor();
        if(process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/${id}-embedded.png`});
        await page.goto(`http://test.local/xylem/index.html#${id}`);
        await page.waitForSelector(id==='draw'?'#dwCtl button':'#pkTable .pk-card');
        await page.evaluate(() => { document.body.style.zoom = '2'; });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${id} overflows at 200%`);
        if(process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/${id}-zoom200.png`,fullPage:true});
      }
      await page.close();
    }
  } finally { await browser.close(); }
});
