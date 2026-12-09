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
  const browser = await chromium.launch();
  const draw = { phase:'ready', now:Date.now(), settings:{style:'sortie',mode:'keyword',keyword:'!참여',recentMin:10,entrySec:60,winners:1,chatSec:30,skipPast:'none',tts:{on:false,announce:false,volume:50,maxLen:60,voice:''}}, tts:{real:true}, entrants:[{uid:'1',nick:'시청자 하나'}], count:1,eligible:1,winnerList:[],chatLines:[],rejected:{subs:0,past:0,staff:0},past:[],pastCount:0 };
  const state = {ok:true,allmind:'test',pack:{version:'1',rollback:[],modules:[{id:'draw',name:'추첨',panel:'draw.panel.js'},{id:'poker',name:'포커',panel:'poker.panel.js'}]},overlays:{draw:1,poker:1},draw};
  const poker = { settings:{betting:'fixed',maxRaises:4,stack:100,sb:1,bb:2,voteSec:20,hands:10,fallback:'passive',endMode:'either',reward:'none',rewardText:'',rewardSound:'',felt:'burgundy',sound:{on:false,volume:35}},view:{phase:'playing',handNo:1,hands:10,street:'flop',me:['As','Kh'],board:['2c','3d','4s'],pot:10,stacks:{stan:90,team:90},bets:{},legal:{actions:['check','call','raise2x','raisepot','allin','fold']}},presets:{}};
  try {
    for (const id of ['poker','draw']) for (const width of [320,390,768,1024,1280]) {
      const page = await browser.newPage({viewport:{width,height:900},hasTouch:true});
      const calls = [];
      await page.addInitScript(() => { const streams=[]; window.EventSource=class { constructor(url){this.url=url;this.listeners={};streams.push(this)} addEventListener(type,fn){this.listeners[type]=fn} close(){} }; window.__emit=(url,type,data)=>streams.filter(s=>s.url===url).forEach(s=>s.listeners[type]?.({data:JSON.stringify(data)})); });
      await page.route('**/*',async route => {
        const p = new URL(route.request().url()).pathname;
        if(p==='/embed') return route.fulfill({contentType:'text/html',body:'<iframe style="width:320px;height:850px;border:0" src="/xylem/index.html?embed=1#'+id+'"></iframe>'});
        if(p==='/api/xylem/state') return route.fulfill({json:state});
        if(p==='/api/poker/stan') return route.fulfill({json:{ok:true,poker}});
        if(p.endsWith('events')) return route.fulfill({contentType:'text/event-stream',body:''});
        if(p==='/api/draw/voices') return route.fulfill({json:{ok:true,real:false}});
        if(p.startsWith('/api/') && route.request().method()==='POST') { calls.push(p); return route.fulfill({json:{ok:true}}); }
        if(p.startsWith('/xylem/')) { try { return route.fulfill({contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html',body:await fs.readFile((process.env.XYLEM_BASELINE_DIR || 'public')+p)}); } catch {} }
        return route.fulfill({status:404,body:''});
      });
      await page.goto(`http://test.local/xylem/index.html#${id}`);
      await page.waitForSelector(id==='draw'?'#dwCtl button':'#pkTable .pk-card');
      if (!process.env.XYLEM_BASELINE_DIR && id === 'poker') {
        assert.equal(await page.locator('#pkLinkRow').isVisible(), false);
        assert.ok(await page.locator('.pk-act-bar').evaluate(e=>[...e.children].every(b=>b.getBoundingClientRect().right <= e.getBoundingClientRect().right + 1 && b.scrollWidth <= b.clientWidth + 1)), 'poker actions overflow');
        const button=page.locator('#pkTable [data-act=check]'); await button.focus();
        await page.evaluate(view=>window.__emit('/api/poker/stan-events','state',view), {...poker.view,vote:{endsAt:Date.now()+30000,options:['call'],counts:{call:3},total:3}});
        assert.equal(await page.locator('#pkTable [data-act=check]').evaluate(e=>e===document.activeElement),true, 'poker action lost focus on voting update');
        assert.ok(await page.locator('#pkTable').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#pkUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)));
        assert.ok(await page.locator('#pkStart').evaluate(el => el.getBoundingClientRect().height >= 44));
        await page.locator('#pkUrl').fill('https://example.test');
        await page.setViewportSize({width: width + 1, height:900});
        assert.equal(await page.locator('#pkUrl').inputValue(), 'https://example.test');
      } else if (!process.env.XYLEM_BASELINE_DIR) {
        assert.ok(await page.locator('#dwWinBox').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#dwUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'winners after setup');
        assert.ok(await page.locator('#dwEnts').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#dwUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)));
      }
      if(process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/${id}-${width}.png`,fullPage:true});
      if (width === 320 && !process.env.XYLEM_BASELINE_DIR) {
        const action = page.locator(id === 'draw' ? '#dwCtl [data-a=draw]' : '#pkTable [data-act=check]');
        await action.focus();
        assert.equal(await action.evaluate(el => el.matches(':focus-visible')), true);
        assert.ok(await action.evaluate(el => { const r = el.getBoundingClientRect(); return r.width >= 44 && r.height >= 44; }));
        await action.tap();
        await page.waitForTimeout(100);
        assert.ok(calls.some(p => p.includes(id === 'draw' ? '/draw/' : '/poker/')));
      }
      if (!process.env.XYLEM_BASELINE_DIR) assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${id} overflows at ${width}`);
      if (id === 'draw' && width === 320 && !process.env.XYLEM_BASELINE_DIR) {
        state.draw = {...draw, phase:'winners', winnerList:[{uid:'winner',nick:'winner'}]};
        await page.waitForFunction(() => !document.querySelector('#dwWinBox').hidden, {timeout:5000});
        assert.equal(await page.locator('#dwWinBox [data-a=redraw]').isVisible(), true);
        assert.ok(await page.locator('#dwWinBox').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('#dwUrl')) & Node.DOCUMENT_POSITION_FOLLOWING)));
        state.draw = draw;
      }
      if (width === 1280 && !process.env.XYLEM_BASELINE_DIR) {
        await page.goto('http://test.local/embed');
        const frame = page.frameLocator('iframe');
        await frame.locator(id === 'draw' ? '#dwCtl button' : '#pkTable .pk-card').first().waitFor();
        if (id === 'poker') {
          assert.ok(await frame.locator('.pk-act-bar').evaluate(e=>[...e.children].every(b=>b.getBoundingClientRect().right<=e.getBoundingClientRect().right+1 && b.scrollWidth<=b.clientWidth+1)));
          assert.ok(await frame.locator('#pkTable [data-act=check]').evaluate(e=>e.getBoundingClientRect().bottom<=innerHeight), 'primary action below embedded viewport');
          assert.equal(await frame.locator('.pk-intro > p').isVisible(), false, 'verbose session help must be collapsed so live actions lead');
        }

        if(process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/${id}-embedded.png`});
        await page.goto(`http://test.local/xylem/index.html#${id}`);
        await page.waitForSelector(id==='draw'?'#dwCtl button':'#pkTable .pk-card');
        await page.setViewportSize({width:640,height:900});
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
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Text document overflows');
    const overflows=await page.locator('#xBody *').evaluateAll(nodes => nodes.filter(e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e); return r.width>0 && (r.left < -1 || r.right>innerWidth+1) && !e.closest('iframe') && !['auto','scroll','hidden'].includes(c.overflowX);}).map(e=>e.tagName+'.'+String(e.className)));
    assert.deepEqual(overflows, [], `Text elements outside viewport: ${overflows}`);
    if (process.env.XYLEM_CAPTURES) await page.screenshot({path:`${process.env.XYLEM_CAPTURES}/text-320.png`,fullPage:true});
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
    assert.ok(await page.locator('#rsList table').first().evaluate(e => e.parentElement.scrollWidth > e.parentElement.clientWidth && getComputedStyle(e.parentElement).overflowX === 'auto'), 'roulette table needs a scroll container');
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

test('pack controls remain visible and focused after a changed poll', async () => {
 const browser=await chromium.launch(); const page=await browser.newPage({viewport:{width:320,height:800}});
 const modules=Array.from({length:12},(_,i)=>({id:`m${i}`,name:`메뉴 ${i}`,panel:'test.panel.js'}));
 const state={ok:true,allmind:'test',pack:{version:'1',rollback:['0'],modules},overlays:{}};
 await page.route('**/*',async r=>{const p=new URL(r.request().url()).pathname;
  if(p==='/api/xylem/state')return r.fulfill({json:state});
  if(p.endsWith('events'))return r.fulfill({contentType:'text/event-stream',body:''});
  if(p==='/xylem/test.panel.js')return r.fulfill({contentType:'text/javascript',body:'export function mount(){}'});
  if(p.startsWith('/xylem/'))try{return r.fulfill({contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html',body:await readFile('public'+p)});}catch{}
  return r.fulfill({status:404,body:''}); });
 try { await page.goto('http://test.local/xylem/index.html#m11'); await page.locator('[aria-current=page]').waitFor();
  const nav=await page.locator('[aria-current=page]').boundingBox(); assert.ok(nav.x>=0 && nav.x+nav.width<=320);
  await page.locator('.x-pack-options summary').click(); const menu=await page.locator('.x-pack-options > .row').boundingBox(); assert.ok(menu.x>=0 && menu.x+menu.width<=320,JSON.stringify(menu));
  await page.locator('.x-pack-options summary').focus(); state.pack.error='changed'; await page.waitForTimeout(2300); assert.equal(await page.locator('.x-pack-options summary').evaluate(e=>e===document.activeElement),true);
 } finally { await browser.close(); }
});

test('desktop pack rollback menu stays within the viewport', async () => {
 const browser=await chromium.launch(); const page=await browser.newPage({viewport:{width:1280,height:800}});
 const modules=Array.from({length:12},(_,i)=>({id:`m${i}`,name:`메뉴 ${i}`,panel:'test.panel.js'}));
 const state={ok:true,allmind:'test',pack:{version:'1',active:true,builtin:'1',rollback:['2026.12.09-release-build-1234567890'],modules},overlays:{}};
 await page.route('**/*',async r=>{const p=new URL(r.request().url()).pathname;
  if(p==='/api/xylem/state')return r.fulfill({json:state});
  if(p.endsWith('events'))return r.fulfill({contentType:'text/event-stream',body:''});
  if(p==='/xylem/test.panel.js')return r.fulfill({contentType:'text/javascript',body:'export function mount(){}'});
  if(p.startsWith('/xylem/'))try{return r.fulfill({contentType:p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':'text/html',body:await readFile('public'+p)});}catch{}
  return r.fulfill({status:404,body:''}); });
 try { await page.goto('http://test.local/xylem/index.html#m11'); await page.locator('[aria-current=page]').waitFor();
  const nav=await page.locator('[aria-current=page]').boundingBox(); assert.ok(nav.x>=0 && nav.x+nav.width<=1280);
  await page.locator('.x-pack-options summary').click(); const menu=await page.locator('.x-pack-options > .row').boundingBox(); assert.ok(menu.x>=0 && menu.x+menu.width<=1280,JSON.stringify(menu));
  await page.locator('.x-pack-options summary').focus(); state.pack.error='changed'; await page.waitForTimeout(2300); assert.equal(await page.locator('.x-pack-options summary').evaluate(e=>e===document.activeElement),true);
 } finally { await browser.close(); }
});

test('safe area padding is applied to shell and roulette sticky bar', async () => {
  const css=await readFile('public/xylem/xylem.css','utf8');
  assert.match(css,/\.x-top[^}]*safe-area-inset-top/s);
  assert.match(css,/\.x-body[^}]*safe-area-inset-bottom/s);
  assert.match(css,/#rsBar[^}]*safe-area-inset-bottom/s);
});

test('Poker form control boundaries contrast with green and charcoal felt', async () => {
 const {FELTS}=await import('../../public/xylem/poker-felt.js');
 const css=await readFile('public/xylem/poker.panel.js','utf8');
 const m=css.match(/\.pk-in, \.pk-sel\s*\{[^}]*border:\s*1px solid #([0-9a-f]{6})/si); assert.ok(m);
 const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16)), border=[...rgb('#'+m[1]),1];
 const blend=(f,b,a)=>f.map((v,i)=>v*a+b[i]*(1-a));
 const lum=c=>c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
 const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((x,y)=>x-y);return (y+.05)/(x+.05)};
 for(const name of ['green','charcoal']) {
  const f=FELTS[name], section=blend(rgb(f.mid),rgb(f.light),.62), edge=blend(border.slice(0,3),rgb('#120e0b'),border[3]);
  const r=ratio(edge,section); console.log(`${name} control edge ${r.toFixed(2)}:1`); assert.ok(r>=3, `${name} boundary ${r.toFixed(2)}:1`);
 }
});

// Computed contrast on the rendered Poker panel: text is hidden and the real composited pixels behind it are sampled, so gradients,
// translucent surfaces and the felt are measured, not assumed. Text needs 4.5:1, meaningful control edges 3:1 (worst pixel wins).
test('rendered Poker text and control edges keep contrast on every felt in active states', async () => {
  const { FELTS } = await import('../../public/xylem/poker-felt.js');
  const browser = await chromium.launch();
  const failures = [];
  try {
    for (const felt of Object.keys(FELTS)) {
      const page = await browser.newPage({ viewport: { width: 480, height: 3200 } });
      const poker = { settings: { betting:'fixed',maxRaises:4,stack:100,sb:1,bb:2,voteSec:20,hands:10,fallback:'passive',endMode:'either',reward:'none',rewardText:'',rewardSound:'',felt,sound:{on:false,volume:35} },
        view: { phase:'playing',felt,handNo:1,hands:10,street:'flop',hasHand:true,button:'team',toAct:'stan',me:['As','Kh'],board:['2c','3d','4s'],pot:10,stacks:{stan:90,team:90},bets:{team:4},rebuys:{team:1},
          legal:{actions:['check','call','raise2x','raisepot','allin','fold'],callAmount:4,raiseTo:{raise2x:8,raisepot:12}}, vote:{endsAt:Date.now()+60000,options:['call'],counts:{call:3},total:3} }, presets:{} };
      const state = { ok:true, allmind:'test', pack:{ version:'1', rollback:[], modules:[{id:'poker',name:'포커',panel:'poker.panel.js'}] }, overlays:{poker:1} };
      await page.route('**/*', async route => {
        const p = new URL(route.request().url()).pathname;
        if (p === '/api/xylem/state') return route.fulfill({ json: state });
        if (p === '/api/poker/stan') return route.fulfill({ json: { ok:true, poker } });
        if (p.endsWith('events')) return route.fulfill({ contentType:'text/event-stream', body:'' });
        if (p.startsWith('/xylem/')) { try { return route.fulfill({ contentType:p.endsWith('.css')?'text/css':p.endsWith('.js')?'text/javascript':'text/html', body: await readFile('public'+p) }); } catch {} }
        return route.fulfill({ status:404, body:'' });
      });
      await page.goto('http://test.local/xylem/index.html#poker');
      await page.waitForSelector('#pkTable [data-act=call]');
      await page.evaluate(() => { document.querySelector('#pkWarn').textContent = '경고 문구 확인'; document.querySelector('.pk-intro').open = true; });
      const lum = c => c.map(v => v/255).map(v => v<=.04045 ? v/12.92 : ((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const ratio = (a,b) => { const [x,y] = [lum(a),lum(b)].sort((x,y)=>x-y); return (y+.05)/(x+.05); };
      const targets = [
        ['text','.pk-sec-head small'],['text','.pk-field'],['text','.pk-label'],['text','.pk-help'],['text','.pk-warn'],['text','.pk-status-pill'],
        ['text','.pk-badge'],['text','.pk-badge.rebuy'],['text','.pk-seat-r .bet'],['text','.pk-vpill'],['text','.pk-btn.call'],['text','.pk-btn.fold'],['text','.pk-btn.raise'],['text','.pk-btn.leather'],
        ['edge','.pk-btn.call'],['edge','.pk-btn.fold'],['edge','.pk-btn.raise'],['edge','.pk-btn.leather'],['edge','.pk-badge.rebuy'],['edge','.pk-in'],
      ];
      for (const [kind, sel] of targets) {
        const n = await page.locator(sel).count(); assert.ok(n > 0, `${sel} is rendered`);
        for (let i = 0; i < n; i++) {
          const loc = page.locator(sel).nth(i);
          if (!(await loc.isVisible())) continue;
          const info = await loc.evaluate((el, kind) => {
            const cs = getComputedStyle(el), r = el.getBoundingClientRect();
            if (kind === 'text' && !el.textContent.trim()) return null;
            const parse = s => (s.match(/[\d.]+/g) || []).map(Number);
            const col = parse(kind === 'text' ? cs.color : cs.borderTopColor);
            let box = r;
            if (kind === 'text') { // measure only the element's own text, not nested controls such as the select inside a field label
              const rects = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).flatMap(n => { const g = document.createRange(); g.selectNodeContents(n); return [...g.getClientRects()]; });
              if (rects.length) { const x1 = Math.min(...rects.map(q => q.left)), y1 = Math.min(...rects.map(q => q.top)), x2 = Math.max(...rects.map(q => q.right)), y2 = Math.max(...rects.map(q => q.bottom)); box = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }; }
            }
            const inset = kind === 'text' && box === r ? Math.min(5, r.height/3, r.width/3) : 0;
            el.dataset.pkSaved = el.getAttribute('style') || '';
            if (kind === 'text') { el.style.setProperty('color', 'transparent', 'important'); el.style.setProperty('text-shadow', 'none', 'important'); for (const c of el.querySelectorAll('*')) c.style.setProperty('color', 'transparent', 'important'); }
            else el.style.setProperty('visibility', 'hidden', 'important');
            return { col, dopacity: cs.opacity, clip: { x: box.x + inset + scrollX, y: box.y + inset + scrollY, width: Math.max(1, box.width - 2*inset), height: Math.max(1, box.height - 2*inset) } };
          }, kind);
          if (!info) continue;
          const png = await page.screenshot({ clip: info.clip });
          const px = await page.evaluate(async b64 => { const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,'+b64)).blob()); const c = new OffscreenCanvas(bmp.width,bmp.height).getContext('2d'); c.drawImage(bmp,0,0); return [...c.getImageData(0,0,bmp.width,bmp.height).data]; }, png.toString('base64'));
          await loc.evaluate(el => { el.setAttribute('style', el.dataset.pkSaved); delete el.dataset.pkSaved; });
          const [r,g,b,a=1] = info.col; let worst = Infinity;
          for (let k = 0; k < px.length; k += 4) { const bg = [px[k],px[k+1],px[k+2]]; const fg = [r,g,b].map((v,j) => v*a + bg[j]*(1-a)); worst = Math.min(worst, ratio(fg, bg)); }
          const need = kind === 'text' ? 4.5 : 3;
          if (worst < need) failures.push(`${felt} ${kind} ${sel}[${i}] ${worst.toFixed(2)}:1 < ${need}`);
        }
      }
      await page.close();
    }
  } finally { await browser.close(); }
  assert.deepEqual(failures, []);
});
