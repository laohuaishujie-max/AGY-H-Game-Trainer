'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

const data = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pp-test-'));
process.env.AGY_DATA_DIR = data;

const { server } = require('../server.js');
const playerprefs = require('../playerprefs.js');

(async () => {
  const company = 'AGYBoxSelfTest';
  const product = 'TempGame_' + process.pid;
  const regPath = `HKCU:\\Software\\${company}\\${product}`;

  const unityDir = path.join(data, 'ACT 动作演示');
  fs.mkdirSync(path.join(unityDir, 'Demo_Data'), { recursive: true });
  fs.writeFileSync(path.join(unityDir, 'Demo.exe'), '');
  fs.writeFileSync(path.join(unityDir, 'UnityPlayer.dll'), '');
  fs.writeFileSync(path.join(unityDir, 'Demo_Data', 'app.info'), `${company}\n${product}\n`);

  assert.equal(playerprefs.stripUnityHash('Gold_h123456789'), 'Gold');
  const info = playerprefs.readAppInfo(unityDir);
  assert.equal(info.company, company);
  assert.equal(info.product, product);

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
    // 1. Add Unity game and verify genre auto-inference ('ACT') and manual update ('SLG')
    let r = await call('/api/games', 'POST', { path: unityDir, launchOnly: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.game.genre, 'ACT');
    const id = r.data.game.id;

    r = await call(`/api/games/${id}/genre`, 'POST', { genre: 'SLG' });
    assert.equal(r.status, 200);
    assert.equal(r.data.game.genre, 'SLG');

    // 2. Test Windows Registry PlayerPrefs read, update, and backup
    if (process.platform === 'win32') {
      const setupScript = `
        New-Item -Path '${regPath}' -Force | Out-Null
        New-ItemProperty -Path '${regPath}' -Name 'Gold_h111' -Value 500 -PropertyType DWord -Force | Out-Null
        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Hero') + 0
        New-ItemProperty -Path '${regPath}' -Name 'PlayerName_h222' -Value $bytes -PropertyType Binary -Force | Out-Null
        New-ItemProperty -Path '${regPath}' -Name 'Screenmanager Is Fullscreen mode_h333' -Value 1 -PropertyType DWord -Force | Out-Null
      `;
      execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(setupScript, 'utf16le').toString('base64')]);

      r = await call(`/api/games/${id}/playerprefs`);
      assert.equal(r.status, 200);
      assert.equal(r.data.supported, true);
      assert.equal(r.data.exists, true);
      const gold = r.data.entries.find(e => e.name === 'Gold');
      const pname = r.data.entries.find(e => e.name === 'PlayerName');
      const sys = r.data.entries.find(e => e.rawName.startsWith('Screenmanager'));
      assert.equal(gold.value, 500);
      assert.equal(pname.value, 'Hero');
      assert.equal(sys.isSystem, true);

      r = await call(`/api/games/${id}/playerprefs`, 'POST', { rawName: 'Gold_h111', value: 99999 });
      assert.equal(r.status, 200);
      assert.ok(fs.existsSync(r.data.backupFile));

      r = await call(`/api/games/${id}/playerprefs`, 'POST', { rawName: 'PlayerName_h222', value: '老槐树' });
      assert.equal(r.status, 200);

      r = await call(`/api/games/${id}/playerprefs`);
      assert.equal(r.data.entries.find(e => e.name === 'Gold').value, 99999);
      assert.equal(r.data.entries.find(e => e.name === 'PlayerName').value, '老槐树');
    }

    console.log('PASS: Genre inference/update, Unity PlayerPrefs read/write/backup');
  } finally {
    server.close();
    if (process.platform === 'win32') {
      try {
        const clean = `Remove-Item -Path 'HKCU:\\Software\\${company}' -Recurse -Force -ErrorAction SilentlyContinue`;
        execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', Buffer.from(clean, 'utf16le').toString('base64')]);
      } catch {}
    }
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exitCode = 1; });
