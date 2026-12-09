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
      const calls = [];
      await page.route('**/*',async route => {
        const p = new URL(route.request().url()).pathname;
        if(p==='/embed') return route.fulfill({contentType:'text/html',body:'<iframe style="width:600px;height:850px;border:0" src="/xylem/index.html?embed=1#'+id+'"></iframe>'});
        if(p==='/api/xylem/state') return route.fulfill({json:state});
        if(p==='/api/poker/stan') return route.fulfill({json:{ok:true,poker}});
        if(p.endsWith('events')) return route.fulfill({contentType:'text/event-stream',body:''});
        if(p==='/api/draw/voices') return route.fulfill({json:{ok:true,real:false}});
        if(p.startsWith('/api/') && route.request().method()==='POST') { calls.push(p); return route.fulfill({json:{ok:true}}); }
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
      if (width === 320 && !process.env.XYLEM_BASELINE) {
        const action = page.locator(id === 'draw' ? '#dwCtl [data-a=draw]' : '#pkTable [data-act=check]');
        await action.focus();
        assert.equal(await action.evaluate(el => el.matches(':focus-visible')), true);
        assert.ok(await action.evaluate(el => { const r = el.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }));
        await action.tap();
        await page.waitForTimeout(100);
        assert.ok(calls.some(p => p.includes(id === 'draw' ? '/draw/' : '/poker/')));
      }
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

test('dimmed active table text retains readable contrast', async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  try {
    await page.setContent('<style>' + await readFile('public/xylem/xylem.css', 'utf8') + '</style><table><tr class="dim"><td class="muted">상태</td></tr></table>');
    const ratio = await page.locator('td').evaluate(el => {
      const rgb = s => s.match(/[\d.]+/g).slice(0,3).map(Number);
      const fg = rgb(getComputedStyle(el).color), bg = rgb(getComputedStyle(document.body).backgroundColor);
      const opacity = Number(getComputedStyle(el).opacity);
      const blend = fg.map((v, i) => v * opacity + bg[i] * (1-opacity));
      const luminance = c => c.map(v => v / 255).map(v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((sum,v,i) => sum + v * [.2126,.7152,.0722][i], 0);
      const [a,b] = [luminance(blend),luminance(bg)].sort((a,b) => a-b);
      return (b+.05)/(a+.05);
    });
    assert.ok(ratio >= 4.5, `dimmed muted text contrast ${ratio.toFixed(2)}:1`);
  } finally { await browser.close(); }
});

test('Text and Roulette fit and respond to coarse touch and keyboard', async () => {
  const browser = await chromium.launch();
  const state = JSON.parse(await readFile('tools/dev/fixtures/xylem-readability-state.json', 'utf8'));
  const requests = [];
  const page = await browser.newPage({viewport:{width:320,height:900},hasTouch:true});
  await page.route('**/*', async route => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/xylem/state') return route.fulfill({json:state});
    if (p.endsWith('events')) return route.fulfill({contentType:'text/event-stream',body:''});
    if (p.startsWith('/api/')) { requests.push(p); return route.fulfill({json:{ok:true}}); }
    if (p.startsWith('/xylem/')) { try { return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html',body:await readFile('public'+p)}); } catch {} }
    return route.fulfill({status:404,body:''});
  });
  page.on('dialog', dialog => dialog.accept());
  try {
    await page.goto('http://test.local/xylem/index.html#text');
    await page.locator('#tText').waitFor();
    await page.locator('#tText').fill('테스트');
    await page.locator('#tSend').focus();
    assert.equal(await page.locator('#tSend').evaluate(el => el.matches(':focus-visible')), true);
    await page.keyboard.press('Enter');
    assert.ok(requests.some(p => p.includes('/text/')));
    await page.locator('[data-id=roulette]').tap();
    await page.locator('#rlSkip').waitFor();
    assert.equal(await page.locator('[data-id=roulette]').getAttribute('aria-current'), 'page');
    assert.ok(await page.locator('#rlSkip').evaluate(el => { const r = el.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }));
    await page.locator('#rlSkip').tap();
    await page.waitForTimeout(100);
    assert.ok(requests.some(p => p.includes('/roulette/')));
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    if (process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/roulette-320.png`,fullPage:true});
  } finally { await browser.close(); }
});

test('translucent active poker badges keep text contrast on every felt', async () => {
  const { FELTS } = await import('../../public/xylem/poker-felt.js');
  const css = await readFile('public/xylem/poker.panel.js', 'utf8');
  const rgba = re => { const m = css.match(re); assert.ok(m, 'badge background is present'); return m.slice(1).map(Number); };
  const badgeColor = rgba(/\.pk-badge \{[^}]*background:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([.\d]+)\)/s);
  const liveColor = rgba(/\.pk-status-pill\.live \{[^}]*background:\s*rgba\((\d+),\s*(\d+),\s*(\d+),\s*([.\d]+)\)/s);
  const rgb = h => [1,3,5].map(i => parseInt(h.slice(i,i+2),16));
  const blend = (f,b,a) => f.map((v,i) => v*a + b[i]*(1-a));
  const lum = c => c.map(v => v/255).map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
  const contrast = (a,b) => { const [x,y] = [lum(a),lum(b)].sort((x,y)=>x-y); return (y+.05)/(x+.05); };
  for (const [name,felt] of Object.entries(FELTS)) {
    // Conservative bright end of each section gradient, composited over the lightest felt.
    const section = blend(rgb(felt.mid), rgb(felt.light), .62);
    const badge = blend(badgeColor.slice(0,3), section, badgeColor[3]);
    const live = blend(liveColor.slice(0,3), rgb(felt.light), liveColor[3]);
    const ratios = [contrast(rgb('#f7df96'), badge), contrast(rgb('#b7ffda'), live)];
    assert.ok(ratios.every(n=>n>=4.5), `${name}: ${ratios.map(n=>n.toFixed(2)).join(', ')}`);
    console.log(`${name}: badge ${ratios[0].toFixed(2)}:1, live ${ratios[1].toFixed(2)}:1`);
  }
});
