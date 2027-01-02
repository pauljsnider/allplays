// Opt-in shipping-SDK smoke. Start a disposable factory testcopy for this checkout,
// then run: node tests/smoke/classic-linked-draft-emulator.mjs <factory-qa-dir> <run-id>
// Stop that same testcopy after the probe, even on failure.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [qaDir, runId] = process.argv.slice(2);
assert(qaDir && runId, 'Provide a disposable testcopy run');
const qa = file => import(pathToFileURL(resolve(qaDir, file)));
const { openAs, NO_NAMES, signIn } = await qa('browser.mjs');
const { findRun } = await qa('testcopy.mjs');
const { PROJECT } = await qa('rewrite.mjs');
const run = findRun(runId);
assert.equal(run.checkout, process.cwd());
assert.equal(PROJECT, 'demo-allplays-qa');
assert.equal(new URL(run.site).origin, 'http://127.0.0.1:' + run.ports.web);
const hub = await fetch('http://127.0.0.1:' + run.ports.hub + '/emulators', { redirect: 'error' }).then(r => r.json());
for (const name of ['auth', 'firestore']) {
  assert.equal(hub[name].host, '127.0.0.1');
  assert.equal(hub[name].port, run.ports[name]);
}
const event = 'draft-'+randomUUID();
const team = 'teams/qa-team-a/practiceSessions/';
const real = team+event;
const shadow = team+'shadow-'+event;
const root = 'http://127.0.0.1:'+run.ports.firestore+'/v1/projects/'+PROJECT+'/databases/(default)/documents/';
const stamp = timestampValue=>({timestampValue});
const str = stringValue=>({stringValue});
const num = n=>({integerValue:String(n)});
const arr = (...values)=>({arrayValue:{values}});
const map = fields=>({mapValue:{fields}});
const nil = {nullValue:null};
const url = '/drills.html#teamId=qa-team-a&eventId='+event+'&source=edit-schedule&eventDate=2027-02-20';
const fields = {
  id:str(shadow.split('/').at(-1)), eventId:str(event), eventType:str('practice'), status:str('draft'), duration:num(63),
  date:stamp('2027-02-20T00:00:00Z'), attendancePlayers:num(0),
  blocks:arr(...[0,1].map(order=>map({order:num(order),drillTitle:str('Saved Drill'),type:str('Technical'),duration:num(10),
    unknown:map({notes:arr(str('Nested synthetic note')), clock:stamp('2027-01-15T17:35:12.123456Z')})})))
};
const created = new Set();
const clients = [];
const gates = [];
async function rawDocument(path,method='GET',body,condition='') {
  const r=await fetch(root+path+condition,{method,redirect:'error',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:body&&JSON.stringify({fields:body})});
  assert.ok(r.ok,method+' '+r.status+' '+path);
  return r.json();
}
async function req(...args) { return (await rawDocument(...args)).fields; }
async function create(path,data) {await req(path,'PATCH',data,'?currentDocument.exists=false');created.add(path);}
async function remove(path) {await req(path,'DELETE');created.delete(path);}
async function fresh(size,role='coach') {
  const b=await openAs({run,role,size});clients.push(b);b.page.setDefaultTimeout(10000);
  return b.page;
}
async function gate(p,channel,predicate,hold=true) {
  const hit=Promise.withResolvers(), release=Promise.withResolvers();
  const requests=[];
  gates.push(release.resolve);
  await p.route(u=>u.hostname==='127.0.0.1'&&Number(u.port)===run.ports.firestore&&u.pathname.endsWith('/'+channel+'/channel'), async route=>{
    const raw=route.request().postData()||'';
    const pieces=[...new URLSearchParams(raw).entries()].filter(([k])=>k.endsWith('_data__')).map(([,v])=>JSON.parse(v));
    if(predicate(pieces,decodeURIComponent(raw))) {
      requests.push(...pieces);
      if(requests.length===pieces.length) {
        hit.resolve();
        if(hold) await release.promise;
      }
    }
    await route.continue();
  });
  return {requests, release:release.resolve, hit:()=>Promise.race([hit.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error('No matching '+channel)),12000).unref())])};
}
const wait=(p,text)=>p.locator('#draft-status').getByText(text,{exact:true}).waitFor();
const save=p=>p.evaluate(()=>window.saveSession());
const press=p=>p.locator('#btn-save-session').press('Enter');
const draftMask=['blocks','date','duration','eventId','eventType','sourcePage','status','updatedAt'];
function draftWrites(pieces){return pieces.flatMap(x=>x.writes||[]).filter(w=>w.update?.fields?.status?.stringValue==='draft' && w.update?.fields?.blocks);}
const findDraft=parts=>draftWrites(parts).length>0;
function numericFixture() {
  const initial=structuredClone(fields);
  const unknown=initial.blocks.arrayValue.values[0].mapValue.fields.unknown.mapValue.fields;
  unknown.wideInteger=num('9007199254740993');
  unknown.integralDouble={doubleValue:12};
  unknown.array=arr(num('-9223372036854775808'),{doubleValue:0});
  return initial;
}

async function touchAndNumbers() {
  const initial=numericFixture();
  await req(real,'PATCH',initial);
  const p=await fresh('phone');
  await p.setViewportSize({width:390,height:844});
  const read=await gate(p,'Listen',(_parts,raw)=>raw.includes(event)&&raw.includes('"eventId"'));
  await p.goto(new URL(url,run.site).href);
  await read.hit();
  const draft=p.locator('#btn-save-session');
  const start=p.getByRole('button',{name:'Start Practice',exact:true});
  async function visible(control) {
    const box=await control.boundingBox();
    assert.ok(box && box.x>=0 && box.x+box.width<=p.viewportSize().width, JSON.stringify(box));
    assert.equal(await p.evaluate(()=>window.scrollX),0);
  }
  await visible(draft);
  await draft.tap();
  await wait(p,'Wait for the practice to load, then save again.');
  await visible(p.locator('#draft-status'));
  read.release();
  await wait(p,'Practice loaded.');
  for(const width of [390,550]) {
    await p.setViewportSize({width,height:844});
    await visible(start);
    await start.tap({trial:true});
    await visible(draft);
    await visible(p.locator('#draft-status'));
  }
  await p.locator('#session-duration').fill('');
  await draft.tap();
  await wait(p,'Session saved');
  const after=await req(real);
  assert.equal(after.duration.integerValue,'60');
  assert.deepEqual(after.blocks,initial.blocks);
  await clients.pop().close();
  console.log('touch controls and exact raw Firestore integers and doubles');
}

async function journey(size,packet) {
  const initial={...fields,...packet};
  await req(real,'PATCH',initial);
  const p=await fresh(size);
  const read=await gate(p,'Listen',(_parts,raw)=>raw.includes(event)&&raw.includes('"eventId"'));
  const writes=await gate(p,'Write',findDraft);
  await p.goto(new URL(url,run.site).href);
  await read.hit();
  await press(p);
  await wait(p,'Wait for the practice to load, then save again.');
  assert.equal(await p.locator('#btn-save-session').evaluate(el=>el===document.activeElement),true);
  await save(p);
  await p.evaluate(()=>window.addFreeTextBlock());
  await save(p);
  read.release();
  await wait(p,'Practice loaded.');
  assert.equal(writes.requests.length,0);
  assert.deepEqual((await req(real)).blocks,fields.blocks);
  await p.evaluate(()=>window.generateHomePacket());
  await p.getByRole('button',{name:'Save Home Packet',exact:true}).waitFor();
  await p.evaluate(()=>window.closeHomePacket());
  await p.locator('#session-duration').fill('83');
  await press(p);
  await writes.hit();
  await wait(p,'Saving draft…');
  assert.equal(await p.locator('#btn-save-session').getAttribute('aria-disabled'),'true');
  await save(p);
  await p.locator('#session-duration').fill('94');
  const before=await req(real);
  assert.equal(before.duration.integerValue,'63');
  const [write]=draftWrites(writes.requests);
  assert.ok(write.update.name.endsWith('/'+real));
  assert.deepEqual(write.updateMask.fieldPaths.sort(),draftMask);
  assert.equal(write.update.fields.duration.integerValue,'83');
  writes.release();
  await wait(p,'Session saved');
  assert.equal(await p.locator('#session-duration').inputValue(),'94');
  assert.equal(draftWrites(writes.requests).length,1);
  const after=await req(real);
  for(const key of ['id','attendance','attendancePlayers','homePacketGenerated','homePacketContent','homePacketReminderDueAt','blocks','date']) assert.deepEqual(after[key],initial[key],key);
  assert.equal(after.duration.integerValue,'83');
  assert.equal((await req(shadow)).sentinel.stringValue,'untouched');
  await p.reload();
  await wait(p,'Practice loaded.');
  assert.equal(await p.locator('#session-duration').inputValue(),'83');
  assert.equal(await p.locator('#canvas-blocks').getByText('Saved Drill',{exact:true}).count(),2);
  console.log(size,'held startup, no replay, one original-path mask, nested data and raw packet/attendance preserved, reload');
  await clients.pop().close();
}

async function denialAndRetry(initial=fields) {
  await req(real,'PATCH',initial);
  const p=await fresh('desktop');
  const writes=await gate(p,'Write',findDraft);
  await p.goto(new URL(url,run.site).href);
  await wait(p,'Practice loaded.');
  await p.locator('#session-duration').fill('77');
  const pending=save(p);
  await writes.hit();
  await remove(real);
  writes.release();
  await pending;
  await wait(p,'Draft not saved. Your edits are still here.');
  assert.equal(await p.locator('#session-duration').inputValue(),'77');
  assert.equal(draftWrites(writes.requests).length,1);
  await create(real,initial);
  await p.locator('#session-duration').fill('86');
  await save(p);
  await wait(p,'Session saved');
  const after=await req(real);
  assert.equal(after.duration.integerValue,'86');
  assert.deepEqual(after.blocks,initial.blocks);
  assert.equal(draftWrites(writes.requests).length,2);
  await clients.pop().close();
  console.log('SDK rejection preserved edits; fresh press saved the new snapshot');
}
async function retired() {
  await req(real,'PATCH',fields);
  const p=await fresh('desktop');
  const writes=await gate(p,'Write',findDraft);
  await p.goto(new URL(url,run.site).href);
  await wait(p,'Practice loaded.');
  await p.locator('#session-duration').fill('84');
  const pending=save(p);
  await writes.hit();
  await p.evaluate(()=>{location.hash='teamId=qa-team-b';});
  await wait(p,'Reload this practice before saving a draft.');
  await save(p);
  await p.evaluate(hash=>{location.hash=hash;},url.split('#')[1]);
  await save(p);
  writes.release();
  await pending;
  await wait(p,'Reload this practice before saving a draft.');
  assert.equal(draftWrites(writes.requests).length,1);
  assert.equal((await req(real)).duration.integerValue,'84');
  await p.reload();
  await wait(p,'Practice loaded.');
  await clients.pop().close();
  console.log('A → B → A retired the original mount; dispatched write settled only on A');
}
async function failedApplyThenEmpty() {
  await req(real,'PATCH',{...fields,attendance:map({players:map({})})});
  const p=await fresh('phone');
  const writes=await gate(p,'Write',findDraft,false);
  await p.goto(new URL(url,run.site).href);
  await wait(p,'Could not load saved practice. Reload to try again.');
  await save(p);
  await press(p);
  assert.equal(draftWrites(writes.requests).length,0);
  await req(real,'PATCH',{...fields,blocks:arr()});
  await p.reload();
  await wait(p,'Practice loaded.');
  await press(p);
  await p.getByText('Add drills to canvas first',{exact:true}).waitFor();
  assert.equal(draftWrites(writes.requests).length,0);
  await clients.pop().close();
  console.log('partial apply failure cannot enable Draft; loaded empty validation stays unchanged');
}
async function publicationAndFamily() {
  await req(real,'PATCH',{...fields,homePacketGenerated:{booleanValue:true},homePacketContent:map({blocks:arr(map({title:str('Published title-only')}))})});
  const parent=await fresh('phone','parent');
  await parent.goto(new URL(url,run.site).href);
  await parent.locator('#canvas-blocks').getByText('Saved Drill',{exact:true}).first().waitFor();
  assert.equal(await parent.locator('#btn-save-session').isVisible(),false);
  await save(parent);
  await parent.getByText('Saving practice plans is only available to coaches and team admins',{exact:true}).waitFor();
  const coach=await fresh('desktop');
  const packetWrites=await gate(coach,'Write',parts=>parts.some(x=>x.writes?.some(w=>w.update?.fields?.homePacketContent)),false);
  await coach.goto(new URL(url,run.site).href);
  await wait(coach,'Practice loaded.');
  await coach.evaluate(()=>window.generateHomePacket());
  await coach.getByRole('button',{name:'Save Home Packet',exact:true}).click();
  await coach.getByText('Home packet saved',{exact:true}).waitFor();
  const [write]=packetWrites.requests.flatMap(x=>x.writes || []).filter(w=>w.update?.fields?.homePacketContent);
  assert.ok(write.update.name.endsWith('/'+real));
  assert.deepEqual(write.updateMask.fieldPaths.sort(),['homePacketContent','homePacketGenerated','homePacketReminderDueAt','updatedAt']);
  const after=await req(real);
  assert.deepEqual(after.blocks,fields.blocks);
  assert.deepEqual(after.attendancePlayers,num(0));
  assert.deepEqual(after.homePacketReminderDueAt,fields.date);
  await clients.pop().close();
  await clients.pop().close();
  console.log('linked parent reads but cannot Draft; explicit publication retains its separate packet mask');
}
async function readOnlyRail() {
  const writesSession = parts => parts.some(part => part.writes?.some(write =>
    write.update?.name?.endsWith('/documents/'+real) || write.delete?.endsWith('/documents/'+real)
  ));
  for (const [size, role, saved] of [
    ['phone', 'coach', false], ['desktop', 'coach', true],
    ['phone', 'parent', true], ['desktop', 'parent', false],
    ['phone', 'assistant', false], ['desktop', 'admin', true], ['phone', 'second-parent', false]
  ]) {
    await req(real,'PATCH',{...fields,aiContext:map({
      opaque:map({clock:stamp('2027-01-15T17:35:12.123456Z')}),
      ...(saved ? {gameIntelligence:map({focus:str('Synthetic saved focus')})} : {})
    })});
    const before=await rawDocument(real);
    const p=await fresh(size,role);
    const writes=await gate(p,'Write',writesSession,false);
    for(let visit=0;visit<2;visit++) {
      if (visit) await p.reload();
      else await p.goto(new URL(url,run.site).href);
      await p.locator('#draft-status').getByText('Practice loaded.',{exact:true}).waitFor({state:'attached'});
      await p.locator('#context-coach-focus').getByText(
        saved ? 'Synthetic saved focus' : /Prioritize compact defensive/
      ).first().waitFor({state:'attached'});
      // The focus renders synchronously just before the old SDK write dispatch.
      // Leave the channel observed while a separate server client reads the exact document.
      await Promise.race([writes.hit(), new Promise(resolve=>setTimeout(resolve,750))]);
      const after=await rawDocument(real);
      assert.equal(writes.requests.length,0,'rail must not attempt a session write');
      assert.deepEqual(after,before,'rail must preserve the raw context, attendance and document version');
    }
    await clients.pop().close();
  }
  console.log('linked rail preserved raw saved documents and attempted zero writes across phone and desktop reloads');
}

async function chatUsesStrictEvidence(size, railFirst) {
  const path = 'teams/qa-team-a/games/game-' + randomUUID();
  await create(path, { type: str('game'), date: stamp(new Date(Date.now() - 1000).toISOString()),
    opponent: str('Synthetic recent opponent'), status: str('completed'), homeScore: num(0), awayScore: num(0) });
  await req(real, 'PATCH', { ...fields, aiContext: map({ opaque: num(0) }) });
  const before = await rawDocument(real);
  const p = await fresh(size);
  const backend = await gate(p, 'Write', parts => parts.some(part => part.writes?.some(write =>
    write.update?.name?.endsWith('/documents/' + real))), false);
  await p.route('**/js/firebase-ai.js?*', route => route.fulfill({
    contentType: 'text/javascript',
    body: `
      export const getAI = () => ({});
      export class GoogleAIBackend {}
      const test = window.gameContextTest = { prompts: [] };
      export const getGenerativeModel = () => ({ async generateContent(prompt) {
        test.prompts.push(prompt);
        if (prompt.startsWith('You are a youth coach analyst')) {
          await new Promise((resolve, reject) => Object.assign(test, { resolve, reject }));
          return { response: { text: () => JSON.stringify({ focus: 'Synthetic display focus' }) } };
        }
        return { response: { text: () => JSON.stringify({ assistantMessage: 'Synthetic verified answer', coreBlocks: [] }) } };
      } });`
  }));
  await p.goto(new URL(url, run.site).href);
  await wait(p, 'Practice loaded.');
  await p.waitForFunction(() => window.gameContextTest?.resolve);
  await p.locator('#context-games').getByText('Synthetic recent opponent').waitFor({ state: 'attached' });
  const release = () => p.evaluate(() => window.gameContextTest.resolve());
  if (railFirst) {
    await release();
    await p.locator('#context-coach-focus').getByText('Synthetic display focus', { exact: true }).first().waitFor({ state: 'attached' });
  }
  assert.equal(backend.requests.length, 0);
  assert.deepEqual(await rawDocument(real), before);
  await p.locator('#chat-input').fill(railFirst ? 'What happened?' : 'Build a plan for today');
  await p.locator('#chat-input').press('Enter');
  await backend.hit();
  await p.locator('#chat-messages').getByText(/Synthetic verified answer/).first().waitFor();
  await p.locator('#chat-messages').getByText(/^Context:/).waitFor({ state: 'detached' });
  const [prompt] = await p.evaluate(() => window.gameContextTest.prompts.filter(p => p.startsWith('You are ALL PLAYS')));
  const context = JSON.parse(prompt.split('Context JSON:\n')[1].split('\n\nCoach ')[0]);
  assert.ok(!prompt.includes('Synthetic display focus'));
  assert.equal(context.recentGames.find(g => g.opponent === 'Synthetic recent opponent').score, '0-0');
  assert.ok(context.gameIntelligence.record.d >= 1);
  if (!railFirst) await release();
  await p.waitForFunction(() => document.querySelector('#context-coach-focus').textContent.includes('Synthetic display focus'));
  const after = await rawDocument(real);
  assert.equal(after.fields.aiContext.mapValue.fields.gameIntelligence.nullValue, null);
  assert.equal(after.fields.attendancePlayers.integerValue, '0');
  await p.reload();
  await wait(p, 'Practice loaded.');
  await p.locator('#chat-messages').getByText(/Synthetic verified answer/).first().waitFor();
  await p.locator('#chat-messages').getByText(/^Context:/).waitFor({ state: 'detached' });
  assert.deepEqual(await rawDocument(real), after);
  assert.equal(backend.requests.flatMap(part => part.writes || []).length, 1);
  await clients.pop().close();
  await remove(path);
  console.log(size + ': held rail and explicit chat kept display evidence out of the prompt and the next stored write');
}

async function diamondRail() {
  const gameId = 'diamond-' + randomUUID();
  const instanceId = randomUUID();
  const path = 'teams/qa-team-a/games/' + gameId;
  const game = { type: str('game'), date: stamp(new Date(Date.now() - 1000).toISOString()),
    opponent: str('Synthetic Diamond opponent with a long schedule label'), status: str('completed'), homeScore: num(0),
    trackingEngine: str('diamond-v2'), diamondProjectionStatus: str('current'), diamondProjectionComplete: { booleanValue: true },
    diamondScorebookInstanceId: str(instanceId), diamondProjectionRevision: num(12),
    diamondProjectionCheckpointHash: str('sha256:' + 'a'.repeat(64)),
    diamondStatConfigSnapshotHash: str('sha256:' + 'b'.repeat(64)),
    diamondProjectionHash: str('sha256:' + 'c'.repeat(64)) };
  const saved = map({ focus: str('Synthetic earlier saved focus') });
  const initial = { ...fields, aiContext: map({ gameIntelligence: saved, opaque: num(0) }) };
  await create(path, game);
  await req(real, 'PATCH', initial);
  const p = await fresh('phone');
  const requests = [];
  await p.route(u => u.origin === new URL(run.site).origin && u.pathname.endsWith('/getPublicDiamondGame'), route => {
    requests.push(route.request().postDataJSON().data);
    return route.fulfill({ json: { result: { instanceId, game: { trackingEngine: 'diamond-v2' },
      events: [], nextCursor: null, complete: true, truncated: false, sourceRevision: 12, projectionToken: 'fixture-replay' } } });
  });
  await p.route('**/js/firebase-ai.js?*', route => route.fulfill({ contentType: 'text/javascript', body: `
    export const getAI = () => ({});
    export class GoogleAIBackend {}
    const prompts = window.diamondPrompts = [];
    export const getGenerativeModel = () => ({ async generateContent(prompt) {
      prompts.push(prompt);
      const data = prompt.startsWith('You are a youth coach analyst')
        ? { focus: 'Synthetic verified Diamond focus', signals: ['Synthetic verified signal'] }
        : { assistantMessage: 'Synthetic Diamond answer' };
      return { response: { text: () => JSON.stringify(data) } };
    } });
  ` }));
  const ask = async () => {
    await p.locator('#chat-input').fill('What was the score?');
    await p.locator('#chat-input').press('Enter');
    await p.locator('#chat-messages').getByText('Synthetic Diamond answer', { exact: true }).last().waitFor();
    await p.locator('#chat-messages').getByText(/^Context:/).waitFor({ state: 'detached' });
    const prompts = await p.evaluate(() => window.diamondPrompts);
    const prompt = prompts.find(item => item.startsWith('You are ALL PLAYS'));
    assert.ok(!prompt.includes('Synthetic earlier saved focus'));
    return { prompts, context: JSON.parse(prompt.split('Context JSON:\n')[1].split('\n\nCoach ')[0]) };
  };
  for (const known of [false, true]) {
    requests.length = 0;
    if (known) {
      await req(real, 'PATCH', initial);
      await req(path, 'PATCH', { ...game, awayScore: str('0') });
      await p.reload();
    } else await p.goto(new URL(url, run.site).href);
    const before = await rawDocument(real);
    await wait(p, 'Practice loaded.');
    await p.locator('#context-games').getByText(known ? 'D 0-0' : 'Score unavailable', { exact: true }).first().waitFor({ state: 'attached' });
    assert.deepEqual(await rawDocument(real), before);
    const { context, prompts } = await ask();
    assert.deepEqual(requests, [{ teamId: 'qa-team-a', gameId, cursor: null, limit: 200 }]);
    assert.equal(prompts.length, known ? 2 : 1);
    assert.equal(context.recentGames.find(g => g.opponent.startsWith('Synthetic Diamond')).score, known ? '0-0' : null);
    const after = (await rawDocument(real)).fields.aiContext.mapValue.fields.gameIntelligence;
    if (known) {
      assert.equal(context.gameIntelligence.focus, 'Synthetic verified Diamond focus');
      assert.equal(after.mapValue.fields.focus.stringValue, 'Synthetic verified Diamond focus');
      assert.equal(await p.locator('#context-trends [data-pattern-signals]').count(), 1);
      await p.reload();
      await wait(p, 'Practice loaded.');
      assert.deepEqual((await rawDocument(real)).fields.aiContext.mapValue.fields.gameIntelligence, after);
    } else {
      assert.equal(context.gameIntelligence, null);
      assert.deepEqual(after, saved);
    }
  }
  await clients.pop().close();
  await remove(path);
  console.log('Diamond unknown and known-zero scores kept different prompts, panels, and next explicit stored focus');
}

async function interruptedRailBack() {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch({ channel: 'chromium', args: [NO_NAMES], ignoreDefaultArgs: ['--disable-back-forward-cache'] });
  // The factory server uses no-store. Rewrite only the cache header on a real
  // loopback HTTP response so Chromium keeps its network address-space checks.
  const proxy = createServer((incoming, outgoing) => {
    const upstream = request({ hostname: '127.0.0.1', port: run.ports.web,
      path: incoming.url, method: incoming.method, headers: incoming.headers }, response => {
      outgoing.writeHead(response.statusCode, { ...response.headers, 'cache-control': 'no-cache' });
      response.pipe(outgoing);
    });
    upstream.on('error', () => { outgoing.writeHead(502); outgoing.end(); });
    incoming.pipe(upstream);
  }).listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const site = 'http://127.0.0.1:' + proxy.address().port;
  const before = await rawDocument(real);
  const client = await openAs({ run, browser: {
    newContext: options => browser.newContext({ ...options, timezoneId: 'America/Los_Angeles' })
  } });
  const { page: p } = client;
  p.setDefaultTimeout(10000);
  try {
    await signIn(p, { ...run, app: site + '/app/' }, 'coach');
    await p.route('**/js/firebase-ai.js?*', route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        export const getAI = () => ({});
        export class GoogleAIBackend {}
        const test = window.backTest = { flights: [] };
        window.addEventListener('pageshow', e => { if (e.isTrusted && e.persisted) test.restored = document.visibilityState; });
        export const getGenerativeModel = () => ({ generateContent() {
          return new Promise(resolve => test.flights.push(focus => resolve({ response: { text: () => JSON.stringify({ focus }) } })));
        } });`
    }));
    await p.goto(new URL('/help.html', site).href);
    await p.goto(new URL(url, site).href);
    await p.waitForFunction(() => window.backTest?.flights.length === 1);
    await p.locator('#session-duration').fill('91');
    await p.goto(new URL('/help.html?away=1', site).href);
    await p.goBack({ waitUntil: 'commit' });
    await p.waitForFunction(() => window.backTest?.restored && window.backTest?.flights.length === 2);
    assert.equal(await p.locator('#session-duration').inputValue(), '91');
    await p.evaluate(() => { window.backTest.flights[1]('Fresh Back focus'); window.backTest.flights[0]('Retired Back focus'); });
    await p.locator('#context-coach-focus').getByText('Fresh Back focus', { exact: true }).first().waitFor({ state: 'attached' });
    assert.equal(await p.locator('#context-coach-focus').getByText('Retired Back focus', { exact: true }).count(), 0);
    assert.equal(await p.evaluate(() => window.backTest.flights.length), 2);
    assert.deepEqual(await rawDocument(real), before);
    await p.goBack({ waitUntil: 'commit' });
    assert.equal(new URL(p.url()).pathname, '/help.html');
    assert.equal(new URL(p.url()).search, '');
    console.log('trusted persisted Back restarted the interrupted rail once and kept the in-page edit');
  } finally {
    await client.close();
    await browser.close();
    await new Promise(resolve => proxy.close(resolve));
  }
}

async function drillFormAiControls() {
  const p=await fresh('phone');
  await p.route('**/js/firebase-ai.js?*', route => route.fulfill({ contentType: 'text/javascript', body: `
    export class GoogleAIBackend {}
    export const getAI = () => ({});
    export const getGenerativeModel = () => ({ async generateContent(prompt) {
      if (!prompt.includes('helping fill a drill form')) throw new Error('No synthetic response');
      if (prompt.includes('Try the failure case')) throw new Error('Synthetic model rejection');
      return { response: { text: () => JSON.stringify({ assistantMessage: 'Drill ready', fields: { title: 'Passing pairs' } }) } };
    } });
  ` }));
  await p.goto(new URL(url,run.site).href);
  await p.locator('#btn-save-session').waitFor();
  await p.locator('#btn-mode-library').click();
  await p.locator('#btn-new-drill').click();
  const input=p.locator('#form-ai-input');
  const ask=p.locator('#form-ai-send-btn');
  const messages=p.locator('#form-ai-messages');

  await input.fill('Suggest a drill');
  await ask.click();
  await messages.getByText('Drill ready',{exact:true}).waitFor();
  assert.equal(await p.locator('#form-drill-title').inputValue(),'Passing pairs');
  assert.ok(await input.isEnabled() && await ask.isEnabled());
  assert.ok(await input.evaluate(el=>document.activeElement===el));

  await input.fill('Try the failure case');
  await input.press('Enter');
  await messages.getByText('I could not update fields automatically (Synthetic model rejection).',{exact:true}).waitFor();
  assert.equal(await p.locator('#form-drill-title').inputValue(),'Passing pairs');
  assert.ok(await input.isEnabled() && await ask.isEnabled());
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  await clients.pop().close();
  console.log('phone drill-form assistant restores controls and renders after model success and rejection');
}

async function standalone() {
  const p=await fresh('desktop');
  const writes=await gate(p,'Write',findDraft,false);
  await p.goto(new URL('/drills.html#teamId=qa-team-a',run.site).href);
  await p.locator('#btn-save-session').waitFor();
  await p.evaluate(()=>window.addFreeTextBlock());
  await save(p);
  await p.locator('#toast').getByText('Session saved',{exact:true}).waitFor();
  const [first]=draftWrites(writes.requests);
  const path=first.update.name.split('/documents/')[1];
  assert.ok(path.startsWith(team));
  created.add(path);
  assert.ok(!first.updateMask,'first standalone Draft creates a new record');
  await p.locator('#session-duration').fill('92');
  await save(p);
  const second=draftWrites(writes.requests)[1];
  assert.equal(second.update.name,first.update.name);
  assert.ok(second.updateMask.fieldPaths.includes('attendancePlayers'));
  assert.equal((await req(path)).duration.integerValue,'92');
  await clients.pop().close();
  console.log('standalone first create and repeat update stay on the same record');
}

try {
 await create(real,fields);
 await create(shadow,{sentinel:str('untouched')});
 await drillFormAiControls();
 await readOnlyRail();
 await chatUsesStrictEvidence('phone', true);
 await chatUsesStrictEvidence('desktop', false);
 await diamondRail();
 await req(real, 'PATCH', fields);
 await interruptedRailBack();
 await touchAndNumbers();
 await journey('phone',{homePacketGenerated:nil,homePacketContent:nil,homePacketReminderDueAt:stamp('2027-01-15T17:35:12.123456Z')});
 await journey('desktop',{homePacketGenerated:{booleanValue:true},homePacketContent:map({blocks:arr(map({title:str('Published title-only')}))}), attendance:nil});
 await journey('desktop',{});
 await denialAndRetry();
 await denialAndRetry(numericFixture());
 await retired();
 await failedApplyThenEmpty();
 await publicationAndFamily();
 await standalone();
} finally {
 for(const release of gates) release();
 await Promise.allSettled(clients.map(b=>b.close()));
 for(const path of [...created].reverse()) await remove(path);
}
