// Run with node --test test_viewer.cjs. Uses the existing apps/web Playwright installation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(require.resolve('@playwright/test', {paths:[path.join(__dirname,'../../apps/web')]}));

const address = '0x'+'ac'.repeat(20);
const checked = new Date().toISOString();
const source = name => ({name, checked, ok:true, count:1, version:'example', url:'', meta:{}});
const event = {address, asset:'USDT', block:125, kind:'restricted', idx:1, tx:'0x'+'fe'.repeat(32), at:checked};
const fact = {address, chain:'eip155:11155111', source:'erc7730', label:'role', entity:'safe', ref:'<img src=x onerror=alert(1)>',
              asset:'', since:checked, until:null, details:{name:'Safe factory'}};
const snapshot = {
  generated:checked, sources:[source('ethereum'),source('erc7730')], facts:[fact], events:[event],
  coverage:{start:101,end:150,head:150,latest:checked,complete:false,segments:[[101,150]]},
};
let browser;
test.before(async () => {browser = await chromium.launch({headless:true});});
test.after(async () => browser?.close());

async function fixture(t, payload=snapshot, before) {
  const page = await browser.newPage();
  const errors = [];
  page.setDefaultTimeout(3500);
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', req => { if (/^https?:/.test(req.url())) errors.push(req.url()); });
  t.after(async () => {await page.close(); assert.deepEqual(errors,[]);});
  if(before) await page.addInitScript(before);
  // Start on a local file so localStorage has the same origin on each refresh.
  const template=fs.readFileSync(path.join(__dirname,'viewer.html'),'utf8');
  async function open(data) {
    await page.goto(require('node:url').pathToFileURL(__filename).href);
    await page.setContent(template.replace('/*__PAYLOAD__*/null', () => JSON.stringify(data).replaceAll('<','\\u003c')));
  }
  await open(payload);
  return {page,open};
}

test('search separates networks and shows issuer status only for mainnet',async t=>{
  const {page}=await fixture(t);
  await page.locator('#query').fill(address.toUpperCase());
  await page.locator('#network').selectOption('eip155:1');
  assert.match(await page.locator('#results').innerText(), /USDT.*受限/);
  await page.locator('#network').selectOption('eip155:11155111');
  const results=page.locator('#results');
  assert.doesNotMatch(await results.innerText(),/USDT/);
  assert.match(await results.innerText(),/safe/);
  await results.locator('summary').first().click();
  await results.getByText(/Safe factory/).first().waitFor();
  assert.equal(await results.locator('img').count(),0);
});

test('an unverified release keeps the historical read without asserting a current restriction', async t=>{
  const past = new Date(Date.now()-28*3600000).toISOString();
  const {page}=await fixture(t,{...snapshot,issuer_labels:{anchor:null},
    events:[{...event,at:past}],statuses:[{address,asset:'USDT',restricted:true,block:140,at:past}]});
  const results = await page.locator('#results').innerText();
  assert.match(results,/USDT · 未知.*历史回读 #140/);
  assert.doesNotMatch(results,/USDT · 受限|正式限制标签/);
});

test('coverage gaps, release, destruction, archived hints and stale data remain distinct', async t=>{
  const {page,open}=await fixture(t,{...snapshot,coverage:{...snapshot.coverage,segments:[[101,129],[132,150]]}});
  const result=page.locator('#results');
  assert.match(await result.innerText(),/USDT · 未知/);
  await open({...snapshot,events:[event,{...event,kind:'destroyed',block:135}]});
  assert.match(await result.innerText(),/USDT · 受限/);
  await open({...snapshot,events:[event,{...event,kind:'released',block:135}]});
  assert.match(await result.innerText(),/USDT · 已解除/);
  await open({...snapshot,sources:[{...source('ethereum'),checked:'2025-01-01T00:00:00Z'}]});
  assert.match(await result.innerText(),/USDT · 未知/);
  await open({...snapshot,events:[],facts:[{...fact,chain:'eip155:1',source:'trust',asset:'USDT',label:'reported_restricted'}]});
  assert.match(await result.innerText(),/历史线索/);
  assert.doesNotMatch(await result.innerText(),/USDT · 受限/);
  await open({...snapshot,statuses:[{address,asset:'USDT',restricted:false,block:150,at:checked}]});
  assert.match(await result.innerText(),/USDT · 冲突/);
});

test('watch entries persist, flag changed evidence on refresh, and can be acknowledged and removed', async t=>{
  const {page,open}=await fixture(t);
  await page.locator('#network').selectOption('eip155:1');
  await page.getByRole('button',{name:'加入观察'}).first().click();
  const list=page.locator('#watchBody');
  assert.match(await list.innerText(),/Ethereum/);
  await open(snapshot);
  assert.doesNotMatch(await list.innerText(),/有变化/);
  await open({...snapshot,events:[event,{...event,kind:'released',block:135}]});
  assert.match(await list.innerText(),/有变化/);
  await list.getByRole('button',{name:'标为已读'}).click();
  assert.doesNotMatch(await list.innerText(),/有变化/);
  await list.getByRole('button',{name:'移除'}).click();
  assert.doesNotMatch(await list.innerText(),/Ethereum/);
});
test('storage failure never reports success', async t=>{
  const {page}=await fixture(t,snapshot,()=>{Storage.prototype.setItem=()=>{throw Error('no space')}});
  await page.getByRole('button',{name:'加入观察'}).first().click();
  assert.match(await page.locator('#watchBody').innerText(),/保存失败/);
  assert.doesNotMatch(await page.locator('#watchBody').innerText(),/Ethereum/);
});

test('mobile layout keeps long identifiers inside the screen', async t=>{
  const {page}=await fixture(t);
  await page.setViewportSize({width:360,height:820});
  await page.locator('article summary').first().click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),360);
});

test('address-book entries stay references and do not assert contract ownership',async t=>{
  const {page}=await fixture(t,{...snapshot,facts:[{...fact,source:'aave',label:'address_book_reference',entity:'aave',details:{role:'POOL'}}]});
  assert.match(await page.locator('#results').innerText(),/地址簿引用 · POOL/);
});

test('asset filter cannot mix a USDT hint into a USDC issuer result', async t=>{
  const {page}=await fixture(t,{...snapshot,events:[{...event,asset:'USDC'}],facts:[{...fact,source:'trust',asset:'USDT',chain:'eip155:1',label:'reported_restricted'}]});
  await page.locator('#asset').selectOption('USDT');
  const result=page.locator('#results');
  assert.doesNotMatch(await result.innerText(),/USDC/);
  await page.getByRole('button',{name:'发行方事件'}).click();
  assert.match(await result.innerText(),/未找到证据/);
});

test('UKSL mentions remain review-only, source freshness and the full Aave notice are visible',async t=>{
  const notice='MIT License\nCopyright 2026 BGD Labs\nExample license text.';
  const {page}=await fixture(t,{...snapshot,events:[],
    sources:[{...source('uksl'),checked:'2025-01-01T00:00:00Z'},{...source('aave'),meta:{notice}}],
    facts:[{...fact,source:'uksl',label:'official_reference',entity:'UKSL:42'}]});
  assert.match(await page.locator('#results').innerText(),/官方名单备注提及 · 待复核/);
  assert.doesNotMatch(await page.locator('#results').innerText(),/官方列名/);
  assert.match(await page.locator('#metrics').innerText(),/官方来源地址/);
  assert.match(await page.locator('#sources').innerText(),/已过期/);
  await page.locator('#sources summary').filter({hasText:'Aave'}).click();
  assert.ok((await page.locator('#sources').innerText()).includes(notice));
});

test('distinguish matched, disputed and unchecked leads and explain history coverage', async t=>{
  const facts=['matched','mismatch','unverified'].map(check=>({...fact,chain:'eip155:1',source:'trust',
    asset:'USDT',label:'reported_restricted',details:{at:checked,check}}));
  const {page}=await fixture(t,{...snapshot,sources:[...snapshot.sources,source('trust')],facts});
  const list=await page.locator('#results').innerText();
  for (const expected of ['已与主网回执匹配','不符待复核','未核实']) assert.ok(list.includes(expected));
  const info=await page.locator('#sources').innerText();
  assert.match(info,/连续日志覆盖/);
  assert.match(info,/未逐块回溯/);
  assert.match(info,/不可相加/);
});

test('historical state is labelled by block and a negative state is not compliance clearance', async t=>{
  const statuses=[{asset:'USDT',address,block:118,restricted:false,at:checked}];
  const {page,open}=await fixture(t,{...snapshot,events:[],statuses,coverage:{...snapshot.coverage,segments:[[101,129],[132,150]]}});
  const result=page.locator('#results');
  assert.match(await result.innerText(),/USDT · 未知.*历史回读 #118/);
  await open({...snapshot,events:[],statuses:[{...statuses[0],block:150}]});
  assert.match(await result.innerText(),/USDT · 未受限.*#150.*不代表合规/);
});
test('watch changes on new or withdrawn evidence without issuer events', async t=>{
  const {page, open}=await fixture(t,snapshot);
  await page.locator('#network').selectOption(fact.chain);
  await page.getByRole('button',{name:'加入观察'}).first().click();
  const extra={...fact,ref:'new evidence'};
  await open({...snapshot,facts:[fact,extra]});
  const list=page.locator('#watchBody');
  assert.match(await list.innerText(),/有变化/);
  await list.getByRole('button',{name:'标为已读'}).click();
  await open({...snapshot,facts:[fact,{...extra,until:checked}]});
  assert.match(await list.innerText(),/有变化/);
});

test('64-hex TRON transaction hashes beginning with 1 and 3 are not Bitcoin addresses', async t=>{
  const facts=['1','3'].map(prefix=>({...fact,source:'trust',chain:'tron',address:'T'+'C'.repeat(33),
    ref:prefix+'a'.repeat(63),asset:'USDT',label:'reported_restricted',details:{at:checked}}));
  const {page}=await fixture(t,{...snapshot,facts});
  await page.locator('#network').selectOption('tron');
  for(const f of facts){
    await page.locator('#query').fill(f.ref.toUpperCase());
    assert.match(await page.locator('#results').innerText(),/历史线索/);
  }
  await page.locator('#query').fill('T'+'c'.repeat(33));
  assert.match(await page.locator('#results').innerText(),/未找到证据/);
});

test('complete addresses cannot match transaction prefixes and base58 never folds case',async t=>{
  const tron='TSFCGGbR57b56C4mXDiW5gZPD8J6CmiMgo';
  const {page}=await fixture(t,{...snapshot,facts:[{...fact,address:tron,chain:'tron'}]});
  for(const term of [event.tx.slice(0,42),tron.toLowerCase()]){
    await page.locator('#query').fill(term);
    assert.match(await page.locator('#results').innerText(),/未找到证据/);
  }
});
test('selecting a subject finds all and only that ID across networks',async t=>{
  const ofac={...fact,source:'ofac',label:'official_listing',entity:'ofac:43421',ref:'ofac:43421:1'};
  const facts=[ofac,{...ofac,chain:'tron',address:'T'+'e'.repeat(33)},
    {...ofac,entity:'ofac:434210',ref:'ofac:434210:1',address:'0x'+'ff'.repeat(20)}];
  const {page}=await fixture(t,{...snapshot,facts});
  await page.locator('#network').selectOption('tron');
  await page.getByRole('button',{name:'关联主体 ofac:43421',exact:true}).click();
  assert.equal(await page.locator('#results article').count(),2);
  assert.equal(await page.locator('#network').inputValue(),'');
  assert.doesNotMatch(await page.locator('#results').innerText(),/434210/);
});

test('a new watch requires the selected network and an address and surfaces first evidence', async t=>{
  const unseen='0x'+'ef'.repeat(20);
  const {page,open}=await fixture(t,snapshot);
  const search=page.locator('#query');
  const button=page.getByRole('button',{name:'加入观察',exact:true});
  await search.fill(unseen);
  assert.equal(await button.count(),0);
  await page.locator('#network').selectOption('eip155:1');
  await button.click();
  await open(snapshot);
  assert.match(await page.locator('#watchBody').innerText(),/等待首条证据/);
  await open({...snapshot,events:[event,{...event,address:unseen}]});
  assert.match(await page.locator('#watchBody').innerText(),/有变化/);
  await page.locator('#network').selectOption('eip155:1');
  await search.fill('T'+'A'.repeat(33));
  assert.equal(await button.count(),0);
});
