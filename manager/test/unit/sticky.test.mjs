import test from 'node:test';
import assert from 'node:assert/strict';
import { StickyHealth, AI_URL } from '../../src/routing/sticky.mjs';
import { GroupScheduler, regionOfNode } from '../../src/routing/scheduler.mjs';

function fixture() {
  const members = ['SG1','SG2','JP1','US1'].map(key => ({ key, label:key, outboundTag:key, kind:'node' }));
  const group = { id:'ai', name:'AI', strategy:'sticky', testUrl:'https://example.org/' };
  const times = { SG1:null, SG2:200, JP1:140, US1:80 };
  let clock = 0;
  const options = {
    group, members, current: members[0], region:m => regionOfNode(m.label), probe:async m => times[m.key],
    active:()=>true, switchTo:async()=>true, speed:()=>null, status:{}, log:()=>{},
    now:()=>clock, pause:async ms=>{clock+=ms;},
  };
  const health = new StickyHealth();
  return { members, group, times, options, health, check:()=>health.check(options) };
}

test('sticky retains healthy or recovered nodes even with much faster peers', async () => {
  const f = fixture();
  f.times.SG1 = 800;
  assert.equal((await f.check()).switched,false);
  let attempts = 0;
  f.options.probe = async (m,url) => url === AI_URL && ++attempts < 3 ? null : 100;
  assert.equal((await f.check()).switched,false);
  assert.equal(attempts,3);
});

test('sticky same region first, quarantine, protection and no failback', async () => {
  const f = fixture();
  assert.equal((await f.check()).to,'SG2');
  f.options.current = f.members[1];
  f.times.SG1 = 10;
  assert.equal((await f.check()).switched,false);
  f.times.SG2 = null;
  let tries=0;
  f.options.probe = async (m,url) => {
    if (m.key==='SG2' && url===AI_URL) tries++;
    return f.times[m.key];
  };
  assert.equal((await f.check()).to,'US1');
  assert.equal(tries,4);
});

test('sticky excludes exhausted and nested members, slow local only as last resort',async()=>{
  const f=fixture();
  f.times.SG2=450;
  f.members[3].exhausted=true;
  assert.equal((await f.check()).to,'JP1');
  f.members[2].kind='group';
  assert.equal((await f.check()).to,'SG2');
});

test('sticky does not switch on common outage or single successful candidate sample', async()=>{
  const f=fixture();
  let successes=0;
  f.options.probe=async(m,url)=>url!==AI_URL ? 80 : m.key==='SG2' && !successes++ ? 90 : null;
  assert.equal((await f.check()).switched,false);
  assert.ok(f.options.status.lastError);
});

test('sticky checks alternate after failed verification and respects cancellation',async()=>{
  const f=fixture();
  f.options.switchTo=async m=>m.key!=='SG2';
  assert.equal((await f.check()).to,'US1');
  f.options.active=()=>false;
  assert.equal((await f.check()).switched,false);
});

test('scheduler persists verified selection only, rolls back on failure and never overwrites manual choice',async t=>{
  const f=fixture();
  f.members[0].exhausted=true;
  let current='SG1', fail=true, manual=false;
  const saved=[];
  const scheduler=new GroupScheduler({
    getPolicy:()=>({enabled:true,groups:[f.group],defaultGroupId:'default'}),
    getResolvedGroups:()=>new Map([['ai',f.members]]),
    clash:async(path,method,body)=>{
      if(path.includes('/delay?')) {
        if (manual) current='US1';
        return { delay:100 };
      }
      if(method==='PUT') current=body.name;
      return {now:current};
    },
    persistSticky:async(g,k)=>{if(fail)throw Error('disk');saved.push(k);},
  });
  scheduler.start();
  t.after(()=>scheduler.stop());
  assert.equal((await scheduler.checkGroup('ai')).error,'disk');
  assert.equal(current,'SG1');
  manual=true;
  assert.equal((await scheduler.checkGroup('ai')).reason,'cancelled');
  assert.equal(current,'US1');
  manual=false;fail=false;current='SG1';
  assert.equal((await scheduler.checkGroup('ai')).switched,true);
  assert.equal(current,'SG2');
  assert.deepEqual(saved,['SG2']);
  assert.equal(scheduler.switchHistory.length,1);
});

test('post-switch verification rolls back before another candidate is tried',async t=>{
  const f=fixture();
  f.members[0].exhausted=true;
  const writes=[];
  let current='SG1';
  const scheduler=new GroupScheduler({
    getPolicy:()=>({enabled:true,groups:[f.group],defaultGroupId:'default'}),
    getResolvedGroups:()=>new Map([['ai',f.members]]),
    clash:async(path,method,body)=>{
      if(path.includes('/delay?')) {
        if (path.includes('group%3Aai') && current==='SG2') throw Error('offline');
        return { delay:path.includes('US1') ? 70 : 100 };
      }
      if(method==='PUT') {current=body.name;writes.push(current);}
      return {now:current};
    },
  });
  scheduler.start();
  t.after(()=>scheduler.stop());
  assert.equal((await scheduler.checkGroup('ai')).to,'US1');
  assert.deepEqual(writes,['SG2','SG1','US1']);
  assert.equal(scheduler.switchHistory.length,1);
});

test('only the selected strategy changes on policy save and reload',async()=>{
  const { PolicyStore, createDefaultPolicy } = await import('../../src/routing/policy.mjs');
  const { mkdtemp, rm, mkdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root=await mkdtemp(join(tmpdir(),'sticky-policy-'));
  try {
    await mkdir(join(root,'manager'));
    const base=await new PolicyStore(root).save(createDefaultPolicy(['sample']),['sample']);
    const next=structuredClone(base);
    next.groups[1].strategy='sticky';
    await new PolicyStore(root).save(next,['sample']);
    const loaded=await new PolicyStore(root).load(['sample']);
    assert.deepEqual(loaded,next);
    assert.deepEqual(loaded.groups[0],base.groups[0]);
  } finally {
    await rm(root,{recursive:true,force:true});
  }
});
