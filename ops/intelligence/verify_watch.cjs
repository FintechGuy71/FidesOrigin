// Offline replay of two real mainnet receipts using the exported viewer and an isolated browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(require.resolve('@playwright/test', {paths:[path.join(__dirname,'../../apps/web')]}));

async function verify() {
  const html = path.resolve(process.argv[2], 'index.html');
  const template = fs.readFileSync(path.join(__dirname, 'viewer.html'), 'utf8');
  const browser = await chromium.launch({headless:true});
  try {
    const page = await browser.newPage({offline:true});
    page.setDefaultTimeout(5000);
    const issues = [];
    page.on('pageerror', err => issues.push(err.message));
    page.on('request', req => { if (/^https?:/.test(req.url())) issues.push('external request'); });
    await page.goto(pathToFileURL(html).href);
    const events = await page.evaluate(() => data.events.filter(e =>
      e.tx.slice(2) === 'e09b7b96680a4c4913065b198ba58a9f93293119fd65c81abd564895dd63cf53' ||
      e.tx.slice(2) === '493425e70981551778649e5ff8f0964e2cae4b238dfd02b241a1a41eca766b63'
    ).sort((a,b) => a.block-b.block));
    assert.deepEqual(events.map(e=>[e.asset,e.block,e.kind]),
      [['USDC',22882848,'restricted'],['USDC',25789921,'released']]);
    const subject = events[0].address;
    assert.equal(subject,events[1].address);
    const watch = page.locator('#watchBody');
    async function show(n) {
      await page.goto(pathToFileURL(__filename).href);
      // Replay only the verified log evidence available at each step. Never pretend to have full historical coverage.
      const payload = {generated:events[n-1].at, sources:[], facts:[], statuses:[],
        events:events.slice(0,n),coverage:{segments:[],complete:false}};
      await page.setContent(template.replace('/*__PAYLOAD__*/null',()=>JSON.stringify(payload).replaceAll('<','\\u003c')));
      await page.locator('#network').selectOption('eip155:1');
      await page.locator('#query').fill(subject);
    }
    await show(1);
    await page.getByRole('button',{name:'加入观察',exact:true}).first().click();
    await show(1);
    assert.doesNotMatch(await watch.innerText(),/有变化/);
    await show(2);
    assert.match(await watch.innerText(),/有变化/);
    await watch.getByRole('button',{name:'标为已读'}).click();
    await show(2);
    assert.doesNotMatch(await watch.innerText(),/有变化/);
    await page.goto(pathToFileURL(html).href);
    await page.locator('#network').selectOption('eip155:1');
    await page.locator('#query').fill(subject);
    assert.match(await page.locator('#results').innerText(),/USDC · (未受限|受限|未知)/);
    assert.match(await watch.innerText(),/Ethereum/);
    assert.deepEqual(issues,[]);
    console.log('USDC replay passed: restricted, duplicate unchanged, released, acknowledged, reopened. No external requests.');
  } finally {
    await browser.close();
  }
}
verify().catch(err => {console.error(err); process.exitCode = 1;});
