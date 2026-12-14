const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const data = fs.mkdtempSync(path.join(os.tmpdir(),'agy-test-'));
process.env.AGY_DATA_DIR = data;
const { server } = require('../server.js');

(async () => {
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  new vm.Script(html.match(/<script>([\s\S]*?)<\/script>/)[1]);
  const fixture = fs.mkdtempSync(path.join(data, 'game-'));
  const js = path.join(fixture, 'www', 'js');
  fs.mkdirSync(path.join(fixture, 'www', 'data'), { recursive: true });
  fs.mkdirSync(path.join(js, 'plugins'), { recursive: true });
  const original = 'var $plugins =\n[\n{"name":"Other","status":true,"description":"","parameters":{}}\n];\n';
  fs.writeFileSync(path.join(js, 'plugins.js'), original);
  fs.writeFileSync(path.join(fixture, 'www', 'data', 'System.json'), JSON.stringify({ gameTitle: '测试游戏' }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(base)).text();
  const token = page.match(/'X-AGY-Session':'([a-f0-9]+)'/)[1];
  assert.equal((await fetch(base + '/api/games')).status,403);
  async function call(route, method='GET', body) {
    const res = await fetch(base + route, { method, headers: { 'X-AGY-Session':token, 'Content-Type':'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  }
  try {
    let r = await call('/api/games','POST',{path:fixture});
    assert.equal(r.status,200); assert.equal(r.data.game.engine,'MV'); assert.equal(r.data.game.name,'测试游戏');
    const id = r.data.game.id;
    r = await call(`/api/games/${id}/mount`,'POST'); assert.equal(r.status,200);
    assert.equal(fs.readFileSync(path.join(js,'plugins.js.bak'),'utf8'),original);
    assert.ok(fs.readFileSync(path.join(js,'plugins.js'),'utf8').includes(id));
    assert.ok(fs.existsSync(path.join(js,'plugins','AGY_TrainerBridge.js')));
    r = await call('/api/bridge/hello','POST',{gameId:id,session:'test'}); assert.equal(r.status,200);
    r = await call(`/api/games/${id}/settings`,'POST',{moveRate:2,locks:{3:17}}); assert.equal(r.status,200);
    r = await call(`/api/games/${id}/command`,'POST',{type:'gold',value:123}); assert.equal(r.status,200);
    r = await call(`/api/bridge/commands?gameId=${id}&session=test`); assert.deepEqual(r.data.commands.map(x=>x.type),['settings','settings','gold']);
    r = await call('/api/bridge/snapshot','POST',{gameId:id,session:'test',state:{gold:123}}); assert.equal(r.status,200);
    r = await call(`/api/games/${id}/state`); assert.equal(r.data.state.gold,123);
    r = await call(`/api/games/${id}/unmount`,'POST'); assert.equal(r.status,200);
    assert.equal(fs.readFileSync(path.join(js,'plugins.js'),'utf8'),original);
    assert.ok(!fs.existsSync(path.join(js,'plugins.js.bak')));
    r = await call(`/api/games/${id}/remove`,'POST'); assert.equal(r.status,200);
    const mz = path.join(fixture, 'mz');
    fs.mkdirSync(path.join(mz,'js','plugins'), { recursive:true });
    fs.mkdirSync(path.join(mz,'data'), { recursive:true });
    fs.writeFileSync(path.join(mz,'js','plugins.js'),'var $plugins = [];\n');
    fs.writeFileSync(path.join(mz,'data','System.json'),JSON.stringify({gameTitle:'MZ 游戏'}));
    r = await call('/api/games','POST',{path:mz}); assert.equal(r.data.game.engine,'MZ');
    const mzId=r.data.game.id;
    if (process.platform === 'win32') {
      // A harmless Windows executable stands in for the game's renamed launcher.
      fs.copyFileSync(process.env.ComSpec, path.join(mz,'星灯物语.exe'));
      fs.writeFileSync(path.join(mz,'notification_helper.exe'),'must never launch');
      r = await call(`/api/games/${mzId}/launch`,'POST');
      assert.equal(r.status,200,JSON.stringify(r.data));
    }
    r = await call(`/api/games/${mzId}/mount`,'POST'); assert.equal(r.status,200);
    assert.ok(fs.existsSync(path.join(mz,'js','plugins','AGY_TrainerBridge.js')));
    r = await call(`/api/games/${mzId}/unmount`,'POST'); assert.equal(r.status,200);
    r = await call(`/api/games/${mzId}/remove`,'POST'); assert.equal(r.status,200);
    const unity = path.join(data, 'Unity 演示');
    fs.mkdirSync(path.join(unity, 'Demo_Data'), { recursive: true });
    fs.writeFileSync(path.join(unity, 'Demo.exe'), '');
    fs.writeFileSync(path.join(unity, 'UnityCrashHandler64.exe'), '');
    fs.writeFileSync(path.join(unity, 'UnityPlayer.dll'), '');
    r = await call('/api/games','POST',{ path: unity });
    assert.equal(r.data.game.engine,'Unity');
    r = await call('/api/games','POST',{ path: unity, launchOnly: true });
    assert.equal(r.data.game.engine,'Unity');
    assert.equal(r.data.game.launchOnly,true);
    const unityId = r.data.game.id;
    assert.equal((await call(`/api/games/${unityId}/numbers`,'POST')).status,400);
    assert.equal((await call(`/api/games/${unityId}/mount`,'POST')).status,400);
    assert.equal((await call(`/api/games/${unityId}/remove`,'POST')).status,200);
    console.log('PASS: UI syntax, MV/MZ detect and mount/restore, bridge handshake/state/commands, settings, remove');
  } finally {
    server.close();
    fs.rmSync(data, { recursive:true, force:true });
  }
})().catch(e => { console.error(e); process.exitCode=1; });
