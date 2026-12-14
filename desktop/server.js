'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');

const saves = require('./saves');
const ROOT = __dirname;
const DATA = process.env.AGY_DATA_DIR || ROOT;
const feedbackUrl = process.env.AGY_FEEDBACK_URL ?? 'https://agy-box-feedback.laohuaishujie.workers.dev/feedback';
const PORT = Number(process.env.AGY_PORT) || 18473;
const HOST = '127.0.0.1';
const GAMES_FILE = path.join(DATA, 'games.json');
const CONFIG_DIR = path.join(DATA, 'config');
const BRIDGE_FILE = path.join(ROOT, 'bridge', 'AGY_TrainerBridge.js');
const CLIENT_FILE = path.join(ROOT, 'public', 'index.html');
const pageToken = crypto.randomBytes(32).toString('hex');
const sessions = new Map();
const queues = new Map();
let games = readJson(GAMES_FILE, []);
if (!Array.isArray(games)) games = [];

const defaults = {
  allAttack: false, oneHit: false, invincible: false, noclip: false,
  noEncounter: false, fastText: false, fastAnimation: false, shopStep99: false,
  moveRate: 1, expRate: 1, goldRate: 1, locks: {}
};

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, file);
}
function configFile(id) { return path.join(CONFIG_DIR, `${id}.json`); }
function settingsFor(id) { return { ...defaults, ...readJson(configFile(id), {}) }; }
function gameById(id) { return games.find(g => g.id === id); }
function displayGameName(title, root) {
  const name = typeof title === 'string' ? title.trim() : '';
  return name && !/^\{SYS\d+\}$/i.test(name) ? name : path.basename(root);
}
function gameFiles(dir, detectNested = false) {
  const root = path.resolve(dir);
  const roots = detectNested && path.basename(root).toLowerCase() === 'www' ? [path.dirname(root),root] : [root];
  const detect = p => findGameRoot(p) || (detectNested && saves.unity(p));
  const direct = roots.map(detect).find(Boolean);
  if (direct) return direct;
  if (detectNested && fs.existsSync(root) && fs.statSync(root).isDirectory()) {
    const matches = fs.readdirSync(root, { withFileTypes: true })
      .filter(entry => entry.isDirectory())
      .map(entry => detect(path.join(root, entry.name))).filter(Boolean);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) throw new Error('此目录下有多个游戏，请选择要添加的游戏文件夹。');
  }
  throw new Error('未找到 RPG Maker MV/MZ 游戏。请选择游戏主程序所在的文件夹。');
}
function findGameRoot(root) {
  for (const [engine, sub] of [['MZ', 'js'], ['MV', path.join('www', 'js')]]) {
    const js = path.join(root, sub);
    if (fs.existsSync(path.join(js, 'plugins.js'))) {
      const system = readJson(path.join(path.dirname(js), 'data', 'System.json'), {});
      return { root, engine, js, name: displayGameName(system.gameTitle, root) };
    }
  }
}
function installed(game) {
  if (game.launchOnly) return false;
  try { return fs.readFileSync(path.join(gameFiles(game.dir).js, 'plugins.js'), 'utf8').includes('AGY_TrainerBridge'); }
  catch { return false; }
}
function publicGame(game) {
  const s = sessions.get(game.id);
  return { ...game, canSearch: game.engine==='Unity' && fs.existsSync(path.join(ROOT,'AGYNumbers.exe')), name: displayGameName(game.name, game.dir), installed: installed(game), connected: !!s && Date.now() - s.lastSeen < 5000 };
}
function enqueue(id, command) {
  const list = queues.get(id) || [];
  list.push(command);
  if (list.length > 200) list.splice(0, list.length - 200);
  queues.set(id, list);
}
function requireGame(id) {
  const game = gameById(id);
  if (!game) throw new Error('游戏不存在或已移出游戏库。');
  return game;
}
function mount(game) {
  const { js } = gameFiles(game.dir);
  const manifest = path.join(js, 'plugins.js');
  const backup = `${manifest}.bak`;
  const bridgeTarget = path.join(js, 'plugins', 'AGY_TrainerBridge.js');
  const original = fs.readFileSync(manifest, 'utf8');
  if (original.includes('AGY_TrainerBridge')) {
    if (!fs.existsSync(backup)) throw new Error('发现已有桥接项，但缺少 plugins.js.bak；为避免覆盖，请手动检查。');
    fs.copyFileSync(BRIDGE_FILE, bridgeTarget);
    return;
  }
  if (fs.existsSync(backup)) throw new Error('plugins.js.bak 已存在；请先检查该备份，避免覆盖原始文件。');
  if (fs.existsSync(bridgeTarget)) throw new Error('游戏中已有同名桥接文件；请先检查，避免覆盖。');
  const match = /\]\s*;?\s*$/.exec(original);
  if (!match) throw new Error('无法安全识别 plugins.js 中插件列表的结尾。');
  const prefix = original.slice(0, match.index);
  const entry = JSON.stringify({ name: 'AGY_TrainerBridge', status: true, description: '本机实时修改器桥接', parameters: { gameId: game.id, port: String(PORT) } });
  const needsComma = !/\[\s*$/.test(prefix) && !/,\s*$/.test(prefix);
  const patched = `${prefix}${needsComma ? ',' : ''}\n${entry}\n${original.slice(match.index)}`;
  fs.mkdirSync(path.dirname(bridgeTarget), { recursive: true });
  fs.copyFileSync(manifest, backup, fs.constants.COPYFILE_EXCL);
  try {
    fs.copyFileSync(BRIDGE_FILE, bridgeTarget, fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(manifest, patched, 'utf8');
  } catch (error) {
    fs.copyFileSync(backup, manifest);
    try { fs.unlinkSync(bridgeTarget); } catch {}
    throw error;
  }
}
function unmount(game) {
  const { js } = gameFiles(game.dir);
  const manifest = path.join(js, 'plugins.js');
  const backup = `${manifest}.bak`;
  if (!fs.existsSync(backup)) throw new Error('找不到 plugins.js.bak，无法安全还原。');
  const current = fs.readFileSync(manifest, 'utf8');
  if (!current.includes('AGY_TrainerBridge')) throw new Error('当前 plugins.js 没有桥接项；请手动检查备份。');
  const original = fs.readFileSync(backup, 'utf8');
  const match = /\]\s*;?\s*$/.exec(original);
  if (!match) throw new Error('备份中的插件列表无法识别，停止还原。');
  const prefix = original.slice(0, match.index);
  const entry = JSON.stringify({ name: 'AGY_TrainerBridge', status: true, description: '本机实时修改器桥接', parameters: { gameId: game.id, port: String(PORT) } });
  const expected = `${prefix}${!/\[\s*$/.test(prefix) && !/,\s*$/.test(prefix) ? ',' : ''}\n${entry}\n${original.slice(match.index)}`;
  if (current !== expected) throw new Error('挂载后 plugins.js 又被修改；为避免覆盖，请先处理这些改动再卸载。');
  fs.copyFileSync(backup, manifest);
  fs.unlinkSync(backup);
  const bridgeTarget = path.join(js, 'plugins', 'AGY_TrainerBridge.js');
  if (fs.existsSync(bridgeTarget)) fs.unlinkSync(bridgeTarget);
  sessions.delete(game.id);
  queues.delete(game.id);
}
function gameExecutable(root) {
  const helpers = new Set(['notification_helper.exe', 'crashpad_handler.exe', 'nacl_helper.exe',
    'unitycrashhandler64.exe', 'unitycrashhandler32.exe']);
  const files = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.exe$/i.test(entry.name))
    .map(entry => entry.name);
  const standard = files.find(name => name.toLowerCase() === 'game.exe');
  if (standard) return standard;
  const candidates = files.filter(name => !helpers.has(name.toLowerCase()));
  const named = candidates.filter(name => name.toLowerCase() !== 'nw.exe');
  if (named.length === 1) return named[0];
  if (candidates.length === 1) return candidates[0];
  throw new Error('无法确定游戏主程序。请从游戏目录手动启动游戏，挂载完成后仍可连接修改器。');
}
async function launch(game, numbers=false) {
  const root = game.launchOnly ? game.dir : gameFiles(game.dir).root;
  const exe = path.join(root, (game.engine==='Unity' && saves.unity(root)?.exe) || gameExecutable(root));
  const helper = path.join(ROOT, 'AGYNumbers.exe');
  if (numbers && (!game.launchOnly || game.engine !== 'Unity' || !fs.existsSync(helper) ||
      !fs.existsSync(path.join(root,'UnityPlayer.dll')) ||
      !fs.existsSync(path.join(root,path.parse(exe).name+'_Data','app.info'))))
    throw Error('请使用桌面版并选择包含 Unity 游戏主程序和 app.info 的目录。');
  const child = spawn(numbers ? helper : exe, numbers ? [exe] : [], { cwd: numbers ? ROOT : root, detached: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', reject);
  });
  child.unref();
}
let pendingPicker = null;
function pickFolder() {
  if (pendingPicker) return pendingPicker;
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class PickerFocus {
  [DllImport("user32.dll")] static extern IntPtr GetLastActivePopup(IntPtr owner);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr owner,uint command);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr unused);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a,uint b,bool attach);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after,int x,int y,int w,int height,uint flags);
  public static bool Activate(IntPtr owner) {
    IntPtr dialog=GetWindow(owner,6); // GW_ENABLEDPOPUP for the modal folder picker
    if(dialog==IntPtr.Zero || dialog==owner) dialog=GetLastActivePopup(owner);
    if(dialog==IntPtr.Zero || dialog==owner || !IsWindowVisible(dialog)) return false;
    uint self=GetCurrentThreadId(), other=GetWindowThreadProcessId(GetForegroundWindow(),IntPtr.Zero);
    bool attached=other!=0 && other!=self && AttachThreadInput(self,other,true);
    try {
      SetWindowPos(dialog,new IntPtr(-1),0,0,0,0,3);
      SetForegroundWindow(dialog);
      return GetForegroundWindow()==dialog;
    } finally { if(attached) AttachThreadInput(self,other,false); }
  }
}
'@
    $owner = New-Object System.Windows.Forms.Form
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $focus = New-Object System.Windows.Forms.Timer
    try {
      $owner.FormBorderStyle = 'None'
      $owner.ShowInTaskbar = $false
      $owner.Width = 1
      $owner.Height = 1
      $owner.StartPosition = 'Manual'
      $owner.Location = [System.Windows.Forms.Cursor]::Position
      $owner.Opacity = 0
      $owner.TopMost = $true
      $owner.Show()
      $owner.Activate()
      $deadline = [DateTime]::UtcNow.AddSeconds(8)
      $focus.Interval = 75
      $focus.add_Tick({ if ([DateTime]::UtcNow -gt $deadline -or [PickerFocus]::Activate($owner.Handle)) { $focus.Stop() } })
      $focus.Start()
    $dialog.Description = '选择游戏主程序所在的文件夹'
      if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
    } finally { $focus.Dispose(); $dialog.Dispose(); $owner.Dispose() }
  `;
  pendingPicker = new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
  }).finally(() => { pendingPicker = null; });
  return pendingPicker;
}
function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
  res.end(body);
}
function bodyJson(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { text += chunk; if (text.length > 16 * 1024 * 1024) { reject(new Error('请求体过大。')); req.destroy(); } });
    req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { reject(new Error('JSON 格式错误。')); } });
    req.on('error', reject);
  });
}
function validateSettings(input) {
  const current = { ...defaults };
  for (const key of ['allAttack','oneHit','invincible','noclip','noEncounter','fastText','fastAnimation','shopStep99']) {
    if (key in input) current[key] = !!input[key];
  }
  for (const key of ['moveRate','expRate','goldRate']) {
    if (key in input) {
      const n = Number(input[key]);
      if (!Number.isFinite(n) || n < 0.1 || n > 100) throw new Error(`${key} 超出 0.1–100 范围。`);
      current[key] = n;
    }
  }
  if (input.locks && typeof input.locks === 'object' && !Array.isArray(input.locks)) {
    current.locks = {};
    for (const [id, value] of Object.entries(input.locks)) {
      if (!/^\d+$/.test(id) || Number(id) < 1 || Number(id) > 99999 || !Number.isFinite(Number(value))) throw new Error('变量锁定值无效。');
      current.locks[id] = Number(value);
    }
  }
  return current;
}
async function handler(req, res) {
  try {
    const host = HOST + ':' + req.socket.localPort;
    if (req.headers.host !== host) return send(res,403,{error:'主机地址不匹配。'});
    const url = new URL(req.url, 'http://' + host);
    const parts = url.pathname.split('/').filter(Boolean);
    const bridge = parts[0] === 'api' && parts[1] === 'bridge';
    const origin = req.headers.origin;
    if (bridge) {
      if (origin && origin !== 'null' && origin !== 'file://' && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin) && !/^app:\/\/[\w.-]+$/.test(origin))
        return send(res,403,{error:'此来源不能访问游戏桥接。'});
      if (origin) res.setHeader('Access-Control-Allow-Origin',origin);
      if (req.method === 'OPTIONS') {
        res.writeHead(204,{'Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type'});return res.end();
      }
    } else if ((origin && origin !== 'http://' + host) || (parts[0] === 'api' && req.headers['x-agy-session'] !== pageToken)) {
      return send(res,403,{error:'请从修改器打开的本机页面操作，服务重启后请刷新。'});
    }
    if (req.method === 'GET' && ['/banner.png','/logo.png','/avatar.png','/wechat.png','/alipay.jpg'].includes(url.pathname)) {
      res.writeHead(200, {'Content-Type':url.pathname.endsWith('.jpg')?'image/jpeg':'image/png'});
      return res.end(fs.readFileSync(path.join(ROOT,'public',url.pathname.slice(1))));
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(CLIENT_FILE,'utf8').replace('__AGY_PAGE_SESSION__',pageToken).replace('__FEEDBACK_ENABLED__',feedbackUrl?'yes':'no');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store','X-Frame-Options':'DENY','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer' });
      return res.end(html);
    }
    if (req.method === 'POST' && url.pathname === '/api/feedback') {
      const {game,engine,version,description,image} = await bodyJson(req);
      if (!feedbackUrl) return send(res,200,{received:false});
      const endpoint = new URL(feedbackUrl);
      if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1')) throw Error('反馈地址无效');
      const body=JSON.stringify({game,engine,version,description,image});
      if(Buffer.byteLength(body)>3600000)throw Error('反馈内容过大，请减少截图。');
      let response;
      try{
        response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
          body,signal:AbortSignal.timeout(45000),redirect:'error'});
      }catch(e){
        const code=e.cause?.code || e.name;
        if(/TIMEOUT/i.test(code))throw Error('等待反馈服务超时，尚未确认是否收到。请稍后再试。');
        if(['ENOTFOUND','EAI_AGAIN'].includes(code))throw Error('无法解析反馈服务域名，其他网站正常也可能出现此情况。');
        if(/CERT|TLS|SSL/.test(code))throw Error('反馈服务的安全连接验证失败。请检查系统时间。');
        throw Error('无法连接反馈服务（'+code+'），请稍后再试。');
      }
      if(response.status===429)return send(res,200,{limited:true});
      if(response.status===413)throw Error('服务拒绝了过大的附件，请减少截图。');
      if(response.status===400)throw Error('服务未接受表单或截图格式，请检查后重试。');
      if(response.status===403)throw Error('反馈请求被服务端拒绝（HTTP 403）。');
      if(!response.ok)throw Error('反馈服务暂不可用（HTTP '+response.status+'），请稍后重试。');
      const result=await response.json().catch(()=>null);
      if(result?.received!==true || typeof result.id!=='string' || !result.id)throw Error('反馈服务未返回有效回执，无法确认是否收到。');
      return send(res,200,{received:true,id:result.id});
    }
    if (req.method === 'POST' && url.pathname === '/api/scan') {
      const {path: folder} = await bodyJson(req);
      if (!folder || !path.isAbsolute(folder)) throw Error('请选择扫描目录。');
      const found = [];
      const pending = [{root:folder,depth:0}];
      for (let i=0; i<pending.length && i<3000; i++) {
        const {root, depth} = pending[i];
        let entries;
        try { entries = await fs.promises.readdir(root,{withFileTypes:true}); }
        catch { continue; }
        const game = findGameRoot(root);
        if (game) { found.push(game); continue; }
        if (saves.unity(root)) {
          found.push({root,name:path.basename(root),engine:'Unity'});
          continue;
        }
        if (depth<3) for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && pending.length<3000)
            pending.push({root:path.join(root,entry.name),depth:depth+1});
        }
      }
      return send(res,200,{found});
    }
    if (req.method === 'GET' && url.pathname === '/api/games') return send(res, 200, { games: games.map(publicGame) });
    if (req.method === 'POST' && url.pathname === '/api/pick-folder') return send(res, 200, { path: await pickFolder() });
    if (req.method === 'POST' && url.pathname === '/api/games') {
      const input = await bodyJson(req);
      if (typeof input.path !== 'string' || !input.path.trim()) throw new Error('请选择游戏目录。');
      let found;
      if (input.launchOnly === true) {
        const root = path.resolve(input.path.trim());
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('游戏目录不存在。');
        const exe = saves.unity(root)?.exe || gameExecutable(root);
        const unity = fs.existsSync(path.join(root, 'UnityPlayer.dll')) &&
          fs.existsSync(path.join(root, path.basename(exe, path.extname(exe)) + '_Data'));
        found = { root, name: path.basename(root), engine: unity ? 'Unity' : 'Windows', launchOnly: true };
      } else {
        try { found = gameFiles(input.path.trim(), true); }
        catch (error) {
          if (!error.message.startsWith('未找到 RPG Maker')) throw error;
          return send(res, 200, { offerLaunchOnly: true });
        }
      }
      const existing = games.find(g => g.dir.toLowerCase() === found.root.toLowerCase());
      if (existing) return send(res, 200, { game: publicGame(existing) });
      const game = { id: crypto.randomUUID(), dir: found.root, name: found.name, engine: found.engine };
      if (found.launchOnly) game.launchOnly = true;
      games.push(game);
      writeJson(GAMES_FILE, games);
      writeJson(configFile(game.id), defaults);
      return send(res, 200, { game: publicGame(game) });
    }
    if (parts[0] === 'api' && parts[1] === 'games' && parts[2] && parts[3]) {
      const game = requireGame(parts[2]);
      const action = parts[3];
      if (game.launchOnly && action==='offline') {
        if(req.method==='GET')return send(res,200,saves.inspect(game));
        if(req.method==='POST')return send(res,200,saves.update(game,await bodyJson(req)));
      }
      if (game.launchOnly && !['state','launch','numbers','remove'].includes(action))
        throw new Error('此游戏目前仅支持启动。');
      if (req.method === 'GET' && action === 'state') {
        const s = sessions.get(game.id);
        return send(res, 200, { game: publicGame(game), settings: settingsFor(game.id), connection: s?.connection, state: s && Date.now()-s.lastSeen<5000 ? s.snapshot : null });
      }
      if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
      if (action === 'recollection') {
        const { ids, connection } = await bodyJson(req);
        const live = sessions.get(game.id);
        if (!live?.snapshot || connection !== live.connection || Date.now() - live.lastSeen >= 5000)
          throw new Error('连接已变化，请重新查看这款游戏的候选开关。');
        const switches = new Map(live.snapshot.switches.map(row => [row.id, row.value]));
        if (!Array.isArray(ids) || !ids.length || ids.some(id => !Number.isSafeInteger(id) || !switches.has(id)))
          throw new Error('选择中有无效开关，请刷新后重试。');
        const changes = [...new Set(ids)].filter(id => !switches.get(id));
        if (changes.length) enqueue(game.id, { type: 'recollectionBatch', ids: changes });
        return send(res, 200, { queued: changes.length });
      }
      if (action === 'saves') {
        const dir = path.join(path.dirname(gameFiles(game.dir).js),'save');
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw Error('未找到默认 save 文件夹，请先在游戏中存档或检查自定义存档路径。');
        execFile(path.join(process.env.SystemRoot,'explorer.exe'),[dir]);
        return send(res,200,{ok:true});
      }
      if (action === 'mount') { mount(game); return send(res, 200, { ok: true }); }
      if (action === 'unmount') { unmount(game); return send(res, 200, { ok: true }); }
      if (action === 'launch' || action === 'numbers') { await launch(game,action === 'numbers'); return send(res, 200, { ok: true }); }
      if (action === 'remove') {
        if (installed(game)) unmount(game);
        games = games.filter(g => g.id !== game.id);
        writeJson(GAMES_FILE, games);
        sessions.delete(game.id); queues.delete(game.id);
        try { fs.unlinkSync(configFile(game.id)); } catch {}
        return send(res, 200, { ok: true });
      }
      if (action === 'settings') {
        const value = validateSettings(await bodyJson(req));
        writeJson(configFile(game.id), value);
        enqueue(game.id, { type: 'settings', value });
        return send(res, 200, { settings: value });
      }
      if (action === 'command') {
        const command = await bodyJson(req);
        if (!command || typeof command !== 'object' || !['gold','heal','actor','item','variable','switch','switchAll'].includes(command.type)) throw new Error('未知修改命令。');
        if (!publicGame(game).connected) throw new Error('游戏尚未连接；请先启动已挂载桥接的游戏。');
        enqueue(game.id, command);
        return send(res, 200, { ok: true });
      }
    }
    if (parts[0] === 'api' && parts[1] === 'bridge') {
      if (req.method === 'POST' && parts[2] === 'hello') {
        const input = await bodyJson(req);
        const game = requireGame(input.gameId);
        const session = String(input.session || '');
        if (!session || session.length > 100) throw new Error('桥接会话无效。');
        sessions.set(game.id, { session, connection: crypto.randomUUID(), lastSeen: Date.now(), snapshot: null });
        queues.set(game.id, [{ type: 'settings', value: settingsFor(game.id) }]);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && parts[2] === 'snapshot') {
        const input = await bodyJson(req);
        const s = sessions.get(input.gameId);
        if (!s || s.session !== input.session) throw new Error('桥接会话已失效。');
        s.snapshot = input.state;
        s.lastSeen = Date.now();
        return send(res, 200, { ok: true });
      }
      if (req.method === 'GET' && parts[2] === 'commands') {
        const id = url.searchParams.get('gameId');
        const s = sessions.get(id);
        if (!s || s.session !== url.searchParams.get('session')) throw new Error('桥接会话已失效。');
        s.lastSeen = Date.now();
        const commands = queues.get(id) || [];
        queues.set(id, []);
        return send(res, 200, { commands: commands.flatMap(c => c.type === 'recollectionBatch'
          ? c.ids.map(id => ({ type: 'switch', id, value: true })) : [c]) });
      }
    }
    send(res, 404, { error: '接口不存在。' });
  } catch (error) { send(res, 400, { error: error.message || String(error) }); }
}

const server = http.createServer(handler);
if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`修改器已启动：http://${HOST}:${PORT}`);
    if (process.platform === 'win32' && process.env.AGY_NO_BROWSER !== '1') {
      execFile('cmd.exe', ['/c', 'start', '', `http://${HOST}:${PORT}`], { windowsHide: true }, error => {
        if (error) console.error(`浏览器未自动打开，请访问 http://${HOST}:${PORT}`);
      });
    }
  });
  server.on('error', error => { console.error(`启动失败：${error.message}`); process.exitCode = 1; });
}
module.exports = { server, handler, gameFiles, mount, unmount, validateSettings };
