'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v3-test-'));
process.env.AGY_DATA_DIR = data;

const { server } = require('../server.js');
const rmvx = require('../rmvx.js');

(async () => {
  // 1. Create synthetic RPG Maker VX Ace game with Marshal 4.8 Save01.rvdata2
  const vxDir = path.join(data, 'DragonQuestVX');
  fs.mkdirSync(path.join(vxDir, 'Data'), { recursive: true });
  fs.writeFileSync(path.join(vxDir, 'Data', 'System.rvdata2'), 'sys');
  fs.writeFileSync(path.join(vxDir, 'Game.ini'), '[Game]\r\nTitle=勇者物语 VXAce\r\n');

  const sampleSaveTree = {
    __t: 'hash',
    hasDefault: false,
    def: null,
    pairs: [
      [{ __t: 'sym', v: 'party' }, { __t: 'obj', cls: 'Game_Party', ivars: [['@gold', 1200]] }],
      [{ __t: 'sym', v: 'actors' }, {
        __t: 'obj', cls: 'Game_Actors', ivars: [[
          '@data',
          [null, {
            __t: 'obj', cls: 'Game_Actor', ivars: [
              ['@name', { __t: 'str', data: Buffer.from('Hero', 'utf8') }],
              ['@level', 5], ['@hp', 120], ['@mp', 30]
            ]
          }]
        ]]
      }],
      [{ __t: 'sym', v: 'variables' }, { __t: 'obj', cls: 'Game_Variables', ivars: [['@data', [null, 10, 20, 30]]] }],
      [{ __t: 'sym', v: 'switches' }, { __t: 'obj', cls: 'Game_Switches', ivars: [['@data', [null, false, true]]] }]
    ]
  };
  const savePath = path.join(vxDir, 'Save01.rvdata2');
  fs.writeFileSync(savePath, rmvx.encodeMarshal(sampleSaveTree));

  // 2. Wolf RPG & SRPG Studio fixtures
  const wolfDir = path.join(data, 'WolfDemo');
  fs.mkdirSync(wolfDir, { recursive: true });
  fs.writeFileSync(path.join(wolfDir, 'Data.wolf'), 'wolf');
  fs.writeFileSync(path.join(wolfDir, 'Game.exe'), '');

  const srpgDir = path.join(data, 'SrpgDemo');
  fs.mkdirSync(srpgDir, { recursive: true });
  fs.writeFileSync(path.join(srpgDir, 'data.dts'), 'srpg');
  fs.writeFileSync(path.join(srpgDir, 'Game.exe'), '');

  // 3. PSP ISO & GBA ROM fixtures
  const romDir = path.join(data, 'Handhelds');
  fs.mkdirSync(romDir, { recursive: true });
  const pspIso = path.join(romDir, 'MonsterHunterP3.iso');
  const isoBuf = Buffer.alloc(4096, 0);
  isoBuf.write('UMD_DATA ULJM-05800|0001', 128, 'ascii');
  fs.writeFileSync(pspIso, isoBuf);

  const gbaRom = path.join(romDir, 'PokemonEmerald.gba');
  const gbaBuf = Buffer.alloc(256, 0);
  gbaBuf.write('POKEMON EMER', 0xA0, 'ascii');
  gbaBuf.write('BPEE', 0xAC, 'ascii');
  fs.writeFileSync(gbaRom, gbaBuf);

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await (await fetch(base)).text();
  const token = page.match(/'X-AGY-Session':'([a-f0-9]+)'/)[1];

  async function call(route, method = 'GET', body) {
    const res = await fetch(base + route, {
      method,
      headers: { 'X-AGY-Session': token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: res.status, data: await res.json() };
  }

  try {
    // Test Scan detects VXAce, WolfRPG, SRPGStudio, PSP, GBA
    let r = await call('/api/scan', 'POST', { path: data });
    assert.equal(r.status, 200);
    const engines = new Set(r.data.found.map(x => x.engine));
    for (const e of ['VXAce', 'WolfRPG', 'SRPGStudio', 'PSP', 'GBA']) assert.ok(engines.has(e), 'Missing engine ' + e);

    // Test Feature 1: VXAce Marshal save edit & backup
    r = await call('/api/games', 'POST', { path: vxDir });
    assert.equal(r.data.game.engine, 'VXAce');
    assert.equal(r.data.game.name, '勇者物语 VXAce');
    const vxId = r.data.game.id;

    r = await call(`/api/games/${vxId}/rmvx`);
    assert.equal(r.data.files.length, 1);
    const saveId = r.data.files[0].id;
    r = await call(`/api/games/${vxId}/rmvx?id=${saveId}`);
    assert.equal(r.data.gold, 1200);
    assert.equal(r.data.actors[0].level, 5);

    // Test Feature 3: Snapshot before editing -> edit -> restore snapshot!
    r = await call(`/api/games/${vxId}/snapshots`, 'POST', { name: '修改前快照' });
    assert.equal(r.status, 200);
    const snapId = r.data.id;

    r = await call(`/api/games/${vxId}/rmvx`, 'POST', {
      id: saveId,
      gold: 88888,
      actors: [{ id: 1, level: 99, hp: 9999, mp: 999 }],
      variables: { 2: 777 }
    });
    assert.equal(r.status, 200);
    assert.ok(fs.existsSync(r.data.backup));

    r = await call(`/api/games/${vxId}/rmvx?id=${saveId}`);
    assert.equal(r.data.gold, 88888);
    assert.equal(r.data.actors[0].level, 99);
    assert.equal(r.data.variables.find(v => v.id === 2).value, 777);

    // Restore snapshot -> gold should go back to 1200 and an auto-backup snapshot created
    r = await call(`/api/games/${vxId}/snapshots/restore`, 'POST', { snapshotId: snapId });
    assert.equal(r.status, 200);
    assert.ok(r.data.autoBackup);

    r = await call(`/api/games/${vxId}/rmvx?id=${saveId}`);
    assert.equal(r.data.gold, 1200);

    // Test Feature 2: Update check endpoint responds cleanly
    r = await call('/api/update-check');
    assert.equal(r.status, 200);
    assert.equal(r.data.currentVersion, '3.3.0');

    // Test Feature 4: PSP & GBA cheats + sync
    r = await call('/api/games', 'POST', { path: pspIso });
    assert.equal(r.data.game.engine, 'PSP');
    assert.equal(r.data.game.gameCode, 'ULJM-05800');
    const pspId = r.data.game.id;

    r = await call(`/api/games/${pspId}/emu/batch`, 'POST', {
      text: '_C1 无限金钱\n_L 0x20000000 0x000F423F\n_C0 穿墙\n_L 0x20000100 0x00000001'
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.added, 2);

    r = await call(`/api/games/${pspId}/emu/sync`, 'POST', {});
    assert.equal(r.status, 200);
    assert.equal(r.data.format, 'ini');
    assert.ok(fs.readFileSync(r.data.filePath, 'utf8').includes('_S ULJM-05800'));

    r = await call('/api/games', 'POST', { path: gbaRom });
    assert.equal(r.data.game.engine, 'GBA');
    assert.equal(r.data.game.gameCode, 'BPEE');
    const gbaId = r.data.game.id;

    r = await call(`/api/games/${gbaId}/emu/custom`, 'POST', { name: '无限大师球', codes: '82025840 0001' });
    assert.equal(r.status, 200);
    r = await call(`/api/games/${gbaId}/emu/sync`, 'POST', {});
    assert.equal(r.status, 200);
    assert.equal(r.data.format, 'cht');
    assert.ok(fs.readFileSync(r.data.filePath, 'utf8').includes('82025840 0001'));

    console.log('PASS: VXAce Marshal save edit, Wolf/SRPG detect, Save Snapshots restore, Update Check, PSP CWCheat & GBA .cht sync');
  } finally {
    server.close();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
