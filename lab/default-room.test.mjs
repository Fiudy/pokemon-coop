import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';

const fixed = '2f84b160cfd4231a';
const alternate = '84af80269518a745';

async function withServer(code, scenario) {
  const folder = await mkdtemp(join(tmpdir(), 'pokecoop-default-room-'));
  const data = join(folder, 'data');
  const env = {...process.env, HOST:'127.0.0.1', PORT:'0', ROOM_DATA:data,
    ROOM_ROM_FILE:join(folder,'no-rom.gba')};
  delete env.POKECOOP_DUEL_ASSETS;
  delete env.POKECOOP_DEFAULT_ROOM;
  if (code !== undefined) env.POKECOOP_DEFAULT_ROOM = code;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd:new URL('../',import.meta.url), env, stdio:['ignore','pipe','pipe'],
  });
  const exited = once(child,'exit');
  let log = '';
  child.stderr.setEncoding('utf8').on('data',chunk=>{log+=chunk;});
  try {
    const port = await new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>reject(new Error('Server did not start: '+log)),10000);
      child.stdout.setEncoding('utf8').on('data',chunk=>{
        log+=chunk;
        const match = /HTTP port:\s*(\d+)/.exec(log);
        if(match){clearTimeout(timeout);resolve(match[1]);}
      });
      child.once('exit',()=>{clearTimeout(timeout);reject(new Error(log));});
    });
    await scenario((path,opts)=>fetch('http://127.0.0.1:'+port+path,{redirect:'manual',...opts}),data);
  } finally {
    child.kill();
    try { await exited; }
    finally { await rm(folder,{recursive:true,force:true}); }
  }
}

test('fixed room opens without invitation and still allows joining', async()=>{
  await withServer(fixed,async(request,data)=>{
    const response = await request('/?rom=manual&janela=compacta&other=drop&sala=invalid');
    assert.equal(response.status,302);
    assert.equal(response.headers.get('location'),'/?sala='+fixed+'&rom=manual&janela=compacta');
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal((await request('/')).headers.get('location'),'/?sala='+fixed);
    assert.deepEqual(await readdir(data),[fixed]);
    const fixedHome=await request('/?sala='+fixed);
    assert.equal(fixedHome.status,200);
    assert.match(await fixedHome.text(),/data-auto-rom="yes"/);
    assert.match(await (await request('/?sala='+fixed+'&rom=manual')).text(),/data-auto-rom="no"/);
    assert.match(await (await request('/?sala='+fixed+'&inicio=manual')).text(),/data-auto-rom="no"/);
    assert.equal((await request('/?inicio=manual')).headers.get('location'),'/?sala='+fixed+'&inicio=manual');
    const joined = await request('/api/rooms/'+fixed+'/join',{
      method:'POST',body:JSON.stringify({name:'Test player'}),
    });
    assert.equal(joined.status,201);
    assert.match((await joined.json()).secret,/^[a-f0-9]{48}$/);
  });
});

test('explicit invite, lobby escape and other paths are unaffected',async()=>{
  await withServer(fixed,async(request)=>{
    const invite=await request('/?sala='+alternate);
    assert.equal(invite.status,200);
    assert.match(await invite.text(),/data-auto-rom="no"/);
    assert.equal((await request('/?lobby=1')).status,200);
    assert.equal((await request('/style.css')).status,200);
    const created = await request('/api/rooms',{method:'POST'});
    assert.equal(created.status,201);
    const {code} = await created.json();
    assert.match(code,/^[a-f0-9]{8}$/);
    assert.equal((await request('/?sala='+code.toUpperCase())).status,200);
    const joined = await request('/api/rooms/'+code+'/join',{
      method:'POST',body:JSON.stringify({name:'Guest'}),
    });
    assert.equal(joined.status,201);
    const {secret} = await joined.json();
    const presence = await request('/api/rooms/'+code+'/presence',{
      method:'POST',headers:{Authorization:'Bearer '+secret},
    });
    assert.equal(presence.status,200);
  });
});

for(const code of [undefined,'../outside','2F84B160CFD4231A',fixed+'\n'])
  test('invalid or unset default preserves launcher: '+JSON.stringify(code),async()=>{
    await withServer(code,async(request,data)=>{
      assert.equal((await request('/')).status,200);
      assert.deepEqual(await readdir(data),[]);
    });
  });
