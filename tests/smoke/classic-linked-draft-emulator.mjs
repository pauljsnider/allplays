// Opt-in shipping-SDK smoke. Start a disposable factory testcopy for this checkout,
// then run: node tests/smoke/classic-linked-draft-emulator.mjs <factory-qa-dir> <run-id>
// Stop that same testcopy after the probe, even on failure.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [qaDir, runId] = process.argv.slice(2);
assert(qaDir && runId, 'Provide a disposable testcopy run');
const qa = file => import(pathToFileURL(resolve(qaDir, file)));
const { openAs } = await qa('browser.mjs');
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
async function req(path,method='GET',body,condition='') {
  const r=await fetch(root+path+condition,{method,redirect:'error',headers:{Authorization:'Bearer owner','Content-Type':'application/json'},body:body&&JSON.stringify({fields:body})});
  assert.ok(r.ok,method+' '+r.status+' '+path);
  return (await r.json()).fields;
}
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
async function standalone(rosterFirst) {
  const p=await fresh('desktop');
  const stream=await gate(p,'Write',findDraft,false);
  const commits=[];
  p.on('request',request=>{
    const url=new URL(request.url());
    if(url.hostname==='127.0.0.1' && Number(url.port)===run.ports.firestore &&
       url.pathname.endsWith('/databases/(default)/documents:commit') && request.method()==='POST') {
      commits.push(request.postDataJSON());
    }
  });
  const roster=await gate(p,'Listen',parts=>parts.some(part=>{
    const query=part.addTarget?.query;
    return query?.parent?.endsWith('/documents/teams/qa-team-a') &&
      query.structuredQuery?.from?.some(source=>source.collectionId==='players');
  }));
  const waitForRoster=()=>p.waitForFunction(()=>document.querySelector('#attendance-list [data-player-id]')!==null);
  await p.goto(new URL('/drills.html#teamId=qa-team-a',run.site).href);
  await roster.hit();
  if(rosterFirst) {
    roster.release();
    await waitForRoster();
  }
  await p.locator('#btn-save-session').waitFor();
  await p.evaluate(()=>window.addFreeTextBlock());
  await save(p);
  await p.locator('#toast').getByText('Session saved',{exact:true}).waitFor();
  const firstWrites=draftWrites(stream.requests);
  assert.equal(firstWrites.length,1,'exactly one standalone Draft creates the record');
  const [first]=firstWrites;
  const path=first.update.name.split('/documents/')[1];
  assert.ok(path.startsWith(team));
  created.add(path);
  assert.ok(!first.updateMask,'first standalone Draft creates a new record');
  const stored = await req(path);
  if(rosterFirst) {
    assert.ok(stored.attendance.mapValue.fields.players.arrayValue.values.length>0);
  } else {
    assert.deepEqual(stored.attendance,nil,'first Draft saved before the roster arrived');
    roster.release();
    await waitForRoster();
  }
  const newerAttendance = map({players:arr(map({playerId:str('fixture'),status:str('absent')})),checkedInCount:num(0)});
  await req(path,'PATCH',{...stored,attendance:newerAttendance,attendancePlayers:num(0)});
  await p.locator('#session-duration').fill('92');
  await save(p);
  const repeatDrafts=parts=>draftWrites(parts).filter(write=>write.update.fields.duration?.integerValue==='92');
  const streamDrafts=repeatDrafts(stream.requests);
  const transactionDrafts=repeatDrafts(commits);
  assert.equal(streamDrafts.length,rosterFirst?1:0,'ordinary Draft uses the SDK Write stream');
  assert.equal(transactionDrafts.length,rosterFirst?0:1,'late-roster Draft uses an SDK transaction');
  const [second]=[...streamDrafts,...transactionDrafts];
  assert.equal(second.update.name,first.update.name);
  assert.ok(!second.updateMask.fieldPaths.some(field => /^attendance(?:[.]|Players$|$)/.test(field)));
  const saved=await req(path);
  assert.equal(saved.duration.integerValue,'92');
  assert.deepEqual(saved.attendance,newerAttendance);
  assert.deepEqual(saved.attendancePlayers,num(0));
  await clients.pop().close();
  console.log('standalone Draft:',rosterFirst?'roster first (Write stream)':'Draft first (transaction commit)', 'same record and raw attendance preserved');
}

try {
 await create(real,fields);
 await create(shadow,{sentinel:str('untouched')});
 await touchAndNumbers();
 await journey('phone',{homePacketGenerated:nil,homePacketContent:nil,homePacketReminderDueAt:stamp('2027-01-15T17:35:12.123456Z')});
 await journey('desktop',{homePacketGenerated:{booleanValue:true},homePacketContent:map({blocks:arr(map({title:str('Published title-only')}))}), attendance:nil});
 await journey('desktop',{});
 await denialAndRetry();
 await denialAndRetry(numericFixture());
 await retired();
 await failedApplyThenEmpty();
 await publicationAndFamily();
 await standalone(true);
 await standalone(false);
} finally {
 for(const release of gates) release();
 await Promise.allSettled(clients.map(b=>b.close()));
 for(const path of [...created].reverse()) await remove(path);
}
