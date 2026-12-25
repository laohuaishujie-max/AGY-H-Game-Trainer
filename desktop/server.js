'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, spawn } = require('node:child_process');

const saves = require('./saves');
const nds = require('./nds');
const playerprefs = require('./playerprefs');
const renpy = require('./renpy');
const unreal = require('./unreal');
const rmvx = require('./rmvx');
const electronSave = require('./electron-save');
const snapshots = require('./snapshots');
const emu = require('./emu');
const unitymeta = require('./unitymeta');
const APP_VERSION = '3.3.0';
const GENRES = new Set(['RPG', 'ACT', 'SLG', 'ADV', 'NDS', '掌机', '其他']);
function inferGenre(game) {
  if (game.genre && GENRES.has(game.genre)) return game.genre;
  if (game.engine === 'NDS') return 'NDS';
  if (game.engine === 'PSP' || game.engine === 'GBA') return '掌机';
  if (['MV', 'MZ', 'VXAce', 'VX', 'XP', 'WolfRPG', 'EasyRPG', 'Bakin'].includes(game.engine)) return 'RPG';
  if (game.engine === 'SRPGStudio') return 'SLG';
  const name = String(game.name || '');
  if (/SLG|策略|三国|曹操|战棋|领主|经营/i.test(name)) return 'SLG';
  if (['RenPy', 'KrKr', 'Tyrano'].includes(game.engine)) return 'ADV';
  if (/ACT|动作|无双|格斗|射击|横版/i.test(name)) return 'ACT';
  if (/ADV|AVG|视觉小说|恋爱|Gal/i.test(name)) return 'ADV';
  return 'RPG';
}
function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.-]/).map(x => Number(x) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[.-]/).map(x => Number(x) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
const ROOT = __dirname;
const DATA = process.env.AGY_DATA_DIR || ROOT;
const feedbackUrl = process.env.AGY_FEEDBACK_URL ?? 'https://agy-box-feedback.laohuaishujie.workers.dev/feedback';
const PORT = Number(process.env.AGY_PORT) || 18473;
const HOST = '127.0.0.1';
const GAMES_FILE = path.join(DATA, 'games.json');
const NDS_CONFIG_FILE = path.join(DATA, 'nds-config.json');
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
  autoTranslate: true, freezeTime: false,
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
function ndsCheatFile(id) { return path.join(CONFIG_DIR, `${id}.nds.json`); }
function renpyConfigFile(id) { return path.join(CONFIG_DIR, `${id}.renpy.json`); }
function readRenpyOptions(id) { return renpy.normalizeOptions(readJson(renpyConfigFile(id), {})); }
function readNdsConfig() {
  const cfg = readJson(NDS_CONFIG_FILE, {});
  return {
    emulatorPath: typeof cfg.emulatorPath === 'string' ? cfg.emulatorPath : '',
    cheatDbPath: typeof cfg.cheatDbPath === 'string' ? cfg.cheatDbPath : '',
    pspEmulatorPath: typeof cfg.pspEmulatorPath === 'string' ? cfg.pspEmulatorPath : '',
    gbaEmulatorPath: typeof cfg.gbaEmulatorPath === 'string' ? cfg.gbaEmulatorPath : '',
    mtoolPath: typeof cfg.mtoolPath === 'string' ? cfg.mtoolPath : ''
  };
}
function scanLocalMtool() {
  const skipDirs = new Set(['windows', 'programdata', '$recycle.bin', 'system volume information', 'node_modules', '.git', 'recovery', 'perflogs', 'msocache', 'winsxs', 'appdata']);
  const priorityRoots = [];
  const normalRoots = [];
  const addTo = (arr, p) => { if (p && fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory()) arr.push(p); };

  if (process.env.USERPROFILE) {
    addTo(priorityRoots, path.join(process.env.USERPROFILE, 'Desktop'));
    addTo(priorityRoots, path.join(process.env.USERPROFILE, 'Downloads'));
    addTo(priorityRoots, path.join(process.env.USERPROFILE, 'Documents'));
  }
  for (const drive of ['D:', 'E:', 'F:', 'G:', 'C:']) {
    for (const sub of ['BaiduNetdiskDownload', 'QuarkCloudDrive', 'MTool', 'Tool', 'Downloads', 'Games']) {
      addTo(priorityRoots, path.join(drive + '\\', sub));
    }
    addTo(normalRoots, drive + '\\');
  }
  if (process.env.LOCALAPPDATA) addTo(normalRoots, path.join(process.env.LOCALAPPDATA, 'Programs'));

  const found = [];
  const seen = new Set();
  const hiQueue = [];
  const loQueue = [];
  const enqueue = (dir, depth, high) => {
    const key = dir.toLowerCase();
    if (seen.has(key) || (hiQueue.length + loQueue.length) >= 15000) return;
    seen.add(key);
    (high ? hiQueue : loQueue).push({ dir, depth });
  };

  for (const r of priorityRoots) enqueue(r, 0, true);
  for (const r of normalRoots) enqueue(r, 0, false);

  function looksLikeMtool(dir, exeName) {
    if (/^mtool\.exe$/i.test(exeName)) return true;
    if (!/^tool\.exe$/i.test(exeName)) return false;
    if (/mtool|翻译/i.test(dir)) return true;
    try {
      const names = fs.readdirSync(dir).map(n => n.toLowerCase());
      return names.some(n => n.includes('mtool') || n === 'resources' || n === 'locales' || n === 'icudtl.dat');
    } catch { return false; }
  }

  let hiIdx = 0, loIdx = 0, visited = 0;
  while (visited < 15000 && found.length < 10) {
    const item = hiIdx < hiQueue.length ? hiQueue[hiIdx++] : loIdx < loQueue.length ? loQueue[loIdx++] : null;
    if (!item) break;
    visited++;
    const { dir, depth } = item;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isFile() && /^(m?tool)\.exe$/i.test(e.name)) {
        if (looksLikeMtool(dir, e.name)) {
          const full = path.join(dir, e.name);
          if (!found.some(x => x.toLowerCase() === full.toLowerCase())) found.push(full);
        }
      } else if (e.isDirectory() && depth < 5 && !e.name.startsWith('.')) {
        if (skipDirs.has(e.name.toLowerCase())) continue;
        const isPriority = /mtool|tool|baidu|quark|download|翻译|游戏/i.test(e.name);
        enqueue(path.join(dir, e.name), depth + 1, isPriority);
      }
    }
  }
  found.sort((a, b) => Number(/mtool\.exe$/i.test(b)) - Number(/mtool\.exe$/i.test(a)));
  return found;
}
function publicNdsConfig() {
  const cfg = readNdsConfig();
  let cheatDbInfo = null;
  if (cfg.cheatDbPath && fs.existsSync(cfg.cheatDbPath)) {
    try { cheatDbInfo = nds.inspectUsrcheatDb(cfg.cheatDbPath); } catch { cheatDbInfo = { valid: false, path: cfg.cheatDbPath }; }
  }
  return {
    emulatorPath: cfg.emulatorPath,
    emulatorKind: nds.detectEmulatorKind(cfg.emulatorPath),
    emulatorExists: !!cfg.emulatorPath && fs.existsSync(cfg.emulatorPath),
    pspEmulatorPath: cfg.pspEmulatorPath,
    pspEmulatorExists: !!cfg.pspEmulatorPath && fs.existsSync(cfg.pspEmulatorPath),
    gbaEmulatorPath: cfg.gbaEmulatorPath,
    gbaEmulatorExists: !!cfg.gbaEmulatorPath && fs.existsSync(cfg.gbaEmulatorPath),
    mtoolPath: cfg.mtoolPath,
    mtoolExists: !!cfg.mtoolPath && fs.existsSync(cfg.mtoolPath),
    cheatDbPath: cfg.cheatDbPath,
    cheatDbInfo
  };
}
function emuCheatFile(id) { return path.join(CONFIG_DIR, `${id}.emu.json`); }
function readEmuCheats(id) {
  const list = readJson(emuCheatFile(id), []);
  return Array.isArray(list) ? list : [];
}
function readNdsState(id) {
  const saved = readJson(ndsCheatFile(id), {});
  return {
    enabledIds: Array.isArray(saved.enabledIds) ? saved.enabledIds : [],
    disabledIds: Array.isArray(saved.disabledIds) ? saved.disabledIds : [],
    customCheats: Array.isArray(saved.customCheats) ? saved.customCheats : []
  };
}
function buildNdsCheats(game) {
  const cfg = readNdsConfig();
  const saved = readNdsState(game.id);
  const enabledSet = new Set(saved.enabledIds);
  const disabledSet = new Set(saved.disabledIds);
  let dbResult = { matchType: 'none', gameTitle: '', cheats: [] };
  if (cfg.cheatDbPath && fs.existsSync(cfg.cheatDbPath)) {
    try { dbResult = nds.lookupUsrcheat(cfg.cheatDbPath, game.gameCode, game.crc32); } catch {}
  }
  const dbCheats = dbResult.cheats.map(c => ({
    ...c,
    enabled: enabledSet.has(c.id) ? true : disabledSet.has(c.id) ? false : !!c.enabled
  }));
  const customCheats = saved.customCheats.map(c => ({
    ...c,
    source: 'custom',
    oneHot: false,
    enabled: !!c.enabled
  }));
  return {
    matchType: dbResult.matchType,
    dbGameTitle: dbResult.gameTitle,
    cheats: [...customCheats, ...dbCheats]
  };
}
function settingsFor(id) { return { ...defaults, ...readJson(configFile(id), {}) }; }
function gameById(id) { return games.find(g => g.id === id); }
function displayGameName(title, root) {
  const name = typeof title === 'string' ? title.trim() : '';
  return name && !/^\{SYS\d+\}$/i.test(name) ? name : path.basename(root);
}
function gameFiles(dir, detectNested = false) {
  const root = path.resolve(dir);
  const roots = detectNested && path.basename(root).toLowerCase() === 'www' ? [path.dirname(root),root] : [root];
  const detect = p => findGameRoot(p) || (detectNested && (renpy.detect(p) || unreal.detect(p) || rmvx.detectClassicEngine(p) || saves.unity(p)));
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
  if (game.launchOnly || ['NDS', 'PSP', 'GBA', 'Unreal', 'VXAce', 'VX', 'XP'].includes(game.engine)) return false;
  if (game.engine === 'RenPy') return renpy.isInstalled(game.dir);
  try { return fs.readFileSync(path.join(gameFiles(game.dir).js, 'plugins.js'), 'utf8').includes('AGY_TrainerBridge'); }
  catch { return false; }
}
function isMtoolDict(filePath) {
  const st = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (!st?.isFile() || st.size < 16 || st.size > 64 * 1024 * 1024) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const sample = Buffer.alloc(Math.min(st.size, 4096));
    fs.readSync(fd, sample, 0, sample.length, 0);
    const head = sample.toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (!head.startsWith('{')) return false;
    const pairs = head.match(/"(?:\\.|[^"\\])*"\s*:\s*"(?:\\.|[^"\\])*"/g) || [];
    return pairs.length >= 2 || (pairs.length >= 1 && /trans|mtool|汉化|翻译|中文|zh|chs|cht/i.test(path.basename(filePath)));
  } catch {
    return false;
  } finally {
    fs.closeSync(fd);
  }
}
const transCache = new Map();
function findTranslationFile(game) {
  if (game.transFile && fs.lstatSync(game.transFile, { throwIfNoEntry: false })?.isFile()) return game.transFile;
  const root = path.resolve(game.dir);
  const cached = transCache.get(root);
  if (cached && Date.now() - cached.at < 15000) return cached.file;
  const priority = [
    path.join(root, 'ManualTransFile.json'),
    path.join(root, 'www', 'ManualTransFile.json'),
    path.join(root, 'TrsData.json'),
    path.join(root, 'www', 'TrsData.json'),
    path.join(root, 'Translation.json')
  ];
  for (const c of priority) {
    if (fs.lstatSync(c, { throwIfNoEntry: false })?.isFile()) {
      transCache.set(root, { file: c, at: Date.now() });
      return c;
    }
  }
  const ignoreDirs = new Set(['data', 'js', 'img', 'audio', 'movies', 'fonts', 'icon', 'save', 'locales', 'swiftshader']);
  const ignoreFiles = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'manifest.json']);
  const scanDirs = [root];
  for (const sub of ['www', 'mtool', 'MTool', 'translate', 'translation', 'translations', 'patch', '汉化', '翻译']) {
    const d = path.join(root, sub);
    if (fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory()) scanDirs.push(d);
  }
  const found = [];
  for (const dir of scanDirs) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
      if (ignoreFiles.has(e.name.toLowerCase())) continue;
      if (ignoreDirs.has(path.basename(dir).toLowerCase())) continue;
      const fp = path.join(dir, e.name);
      if (isMtoolDict(fp)) {
        const score = /trans|mtool|汉化|翻译|中文|zh|chs|cht/i.test(e.name) ? 2 : 1;
        const size = fs.lstatSync(fp).size;
        found.push({ fp, score, size });
      }
    }
  }
  found.sort((a, b) => b.score - a.score || b.size - a.size);
  const picked = found.length ? found[0].fp : '';
  transCache.set(root, { file: picked, at: Date.now() });
  return picked;
}
function publicGame(game) {
  const s = sessions.get(game.id);
  const genre = inferGenre(game);
  if (game.engine === 'NDS') {
    const saved = readNdsState(game.id);
    const enabledCount = saved.enabledIds.length + saved.customCheats.filter(c => c.enabled).length;
    return { ...game, genre, canSearch: false, name: displayGameName(game.name, game.dir), installed: false, connected: false, enabledCheats: enabledCount };
  }
  if (game.engine === 'PSP' || game.engine === 'GBA') {
    const enabledCount = readEmuCheats(game.id).filter(c => c.enabled).length;
    return { ...game, genre, canSearch: false, name: displayGameName(game.name, game.dir), installed: false, connected: false, enabledCheats: enabledCount };
  }
  const transPath = findTranslationFile(game);
  return { ...game, genre, transFile: transPath ? path.basename(transPath) : '', transPath, canSearch: !['NDS', 'PSP', 'GBA'].includes(game.engine) && fs.existsSync(path.join(ROOT,'AGYNumbers.exe')), name: displayGameName(game.name, game.dir), installed: installed(game), connected: !!s && Date.now() - s.lastSeen < 5000 };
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
    'unitycrashhandler64.exe', 'unitycrashhandler32.exe', 'config.exe', 'setting.exe', 'settings.exe',
    'editor.exe', 'setup.exe', 'unins000.exe', 'crashreportclient.exe']);
  const files = fs.readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isFile() && /\.exe$/i.test(entry.name))
    .map(entry => entry.name);
  const standard = files.find(name => name.toLowerCase() === 'game.exe') || files.find(name => name.toLowerCase() === 'gamepro.exe');
  if (standard) return standard;
  const candidates = files.filter(name => !helpers.has(name.toLowerCase()));
  const named = candidates.filter(name => name.toLowerCase() !== 'nw.exe');
  if (named.length === 1) return named[0];
  if (candidates.length === 1) return candidates[0];
  throw new Error('无法确定游戏主程序。请从游戏目录手动启动游戏，挂载完成后仍可连接修改器。');
}
async function launch(game, numbers=false) {
  if (game.engine === 'PSP' || game.engine === 'GBA') {
    const cfg = readNdsConfig();
    const emuExe = game.engine === 'PSP' ? cfg.pspEmulatorPath : cfg.gbaEmulatorPath;
    if (!emuExe || !fs.existsSync(emuExe)) {
      throw new Error(game.engine === 'PSP'
        ? '请先在「软件设置」中配置本机 PPSSPP 模拟器（PPSSPPWindows64.exe）。'
        : '请先在「软件设置」中配置本机 GBA 模拟器（如 mGBA.exe / visualboyadvance-m.exe）。');
    }
    if (!game.romPath || !fs.existsSync(game.romPath)) throw new Error('找不到游戏 ROM 文件。');
    const cheats = readEmuCheats(game.id);
    if (cheats.length) {
      if (game.engine === 'PSP') emu.syncPspCheats(game, cheats, emuExe);
      else emu.syncGbaCheats(game, cheats);
    }
    const child = spawn(emuExe, [game.romPath], { cwd: path.dirname(emuExe), detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    return;
  }
  if (game.engine === 'NDS') {
    const cfg = readNdsConfig();
    if (!cfg.emulatorPath || !fs.existsSync(cfg.emulatorPath)) {
      throw new Error('请先在「软件设置」或 NDS 面板中配置本机 NDS 模拟器（如 melonDS.exe 或 DeSmuME.exe）。');
    }
    if (!game.romPath || !fs.existsSync(game.romPath)) {
      throw new Error('找不到 NDS ROM 文件，请确认文件未被移动或删除。');
    }
    const { cheats } = buildNdsCheats(game);
    if (cheats.length) nds.syncCheatsToEmulator(game, cheats, cfg.emulatorPath);
    const child = spawn(cfg.emulatorPath, [game.romPath], { cwd: path.dirname(cfg.emulatorPath), detached: true, stdio: 'ignore' });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    return;
  }
  const root = (game.launchOnly || ['RenPy', 'Unreal', 'VXAce', 'VX', 'XP'].includes(game.engine)) ? game.dir : gameFiles(game.dir).root;
  const ueInfo = game.engine === 'Unreal' ? unreal.detect(root) : null;
  const exe = ueInfo ? ueInfo.shippingExe : path.join(root, (game.engine==='Unity' && saves.unity(root)?.exe) || (game.engine==='RenPy' && renpy.detect(root)?.exe) || gameExecutable(root));
  const helper = path.join(ROOT, 'AGYNumbers.exe');
  if (numbers && (!fs.existsSync(helper) || !fs.existsSync(exe)))
    throw Error('请使用桌面版并确认游戏主程序 (.exe) 存在。');
  const child = spawn(numbers ? helper : exe, numbers ? [exe] : [], { cwd: numbers ? ROOT : path.dirname(exe), detached: true, stdio: 'ignore' });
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
function pickFile(kind = 'nds') {
  if (pendingPicker) return pendingPicker;
  const presets = {
    nds: { title: '选择掌机 ROM 文件 (.nds / .iso / .cso / .gba)', filter: '掌机 ROM (*.nds;*.iso;*.cso;*.gba)|*.nds;*.iso;*.cso;*.gba|NDS (*.nds)|*.nds|PSP (*.iso;*.cso)|*.iso;*.cso|GBA (*.gba)|*.gba|所有文件 (*.*)|*.*' },
    exe: { title: '选择模拟器主程序 (.exe)', filter: '可执行程序 (*.exe)|*.exe' },
    dat: { title: '选择 NDS 金手指数据库 (usrcheat.dat)', filter: '金手指数据库 (*.dat)|*.dat|所有文件 (*.*)|*.*' },
    json: { title: '选择 MTool 翻译文件 (ManualTransFile.json)', filter: 'MTool 翻译文件 (*.json)|*.json|所有文件 (*.*)|*.*' }
  };
  const preset = presets[kind] || presets.nds;
  const escPs = s => s.replace(/'/g, "''");
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    Add-Type -AssemblyName System.Windows.Forms
    $owner = New-Object System.Windows.Forms.Form
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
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
      $dialog.Title = '${escPs(preset.title)}'
      $dialog.Filter = '${escPs(preset.filter)}'
      $dialog.CheckFileExists = $true
      if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Write($dialog.FileName) }
    } finally { $dialog.Dispose(); $owner.Dispose() }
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
  for (const key of ['allAttack','oneHit','invincible','noclip','noEncounter','fastText','fastAnimation','shopStep99','autoTranslate','freezeTime']) {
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
        const rp = renpy.detect(root);
        if (rp) {
          found.push({ root: rp.root, name: rp.name, engine: 'RenPy' });
          continue;
        }
        const ue = unreal.detect(root);
        if (ue) {
          found.push({ root: ue.root, name: ue.name, engine: 'Unreal' });
          continue;
        }
        const classic = rmvx.detectClassicEngine(root);
        if (classic) {
          found.push({ root: classic.root, name: classic.name, engine: classic.engine });
          continue;
        }
        if (saves.unity(root)) {
          found.push({root,name:path.basename(root),engine:'Unity'});
          continue;
        }
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const fp = path.join(root, entry.name);
          if (/\.nds$/i.test(entry.name)) {
            try {
              const rom = nds.readRom(fp);
              found.push({ root: rom.romPath, name: rom.name, engine: 'NDS', gameCode: rom.gameCode, crc32Hex: rom.crc32Hex });
            } catch {}
          } else if (/\.gba$/i.test(entry.name)) {
            try {
              const rom = emu.readGbaRom(fp);
              found.push({ root: rom.romPath, name: rom.name, engine: 'GBA', gameCode: rom.gameCode });
            } catch {}
          } else if (/\.(iso|cso)$/i.test(entry.name)) {
            try {
              const rom = emu.readPspRom(fp);
              found.push({ root: rom.romPath, name: rom.name, engine: 'PSP', gameCode: rom.gameCode });
            } catch {}
          }
        }
        if (depth<3) for (const entry of entries) {
          if (entry.isDirectory() && !entry.name.startsWith('.') && pending.length<3000)
            pending.push({root:path.join(root,entry.name),depth:depth+1});
        }
      }
      return send(res,200,{found});
    }
    if (req.method === 'GET' && url.pathname === '/api/update-check') {
      const baiduUrl = 'https://pan.baidu.com/s/1kvhUlzzpmirO5OKEb6a5_A?pwd=7777';
      const baiduCode = '7777';
      const fallbackRelease = 'https://github.com/laohuaishujie-max/AGY-H-Game-Trainer/releases';
      try {
        const resUp = await fetch('https://api.github.com/repos/laohuaishujie-max/AGY-H-Game-Trainer/releases/latest', {
          headers: { 'Accept': 'application/vnd.github+json', 'User-Agent': 'AGY-Box/' + APP_VERSION },
          signal: AbortSignal.timeout(5000)
        });
        if (!resUp.ok) return send(res, 200, { currentVersion: APP_VERSION, hasUpdate: false, checked: false, baiduUrl, baiduCode });
        const rel = await resUp.json();
        const latest = String(rel.tag_name || '').replace(/^v/i, '');
        const setupAsset = (rel.assets || []).find(a => /\.exe$/i.test(a.name));
        const downloadUrl = setupAsset?.browser_download_url || rel.html_url || fallbackRelease;
        const mirrorUrl = setupAsset?.browser_download_url ? ('https://ghfast.top/' + setupAsset.browser_download_url) : '';
        return send(res, 200, {
          checked: true,
          currentVersion: APP_VERSION,
          latestVersion: latest,
          hasUpdate: compareSemver(latest, APP_VERSION) > 0,
          releaseUrl: rel.html_url || fallbackRelease,
          downloadUrl,
          mirrorUrl,
          baiduUrl,
          baiduCode,
          notes: String(rel.body || '').slice(0, 600),
          publishedAt: rel.published_at || ''
        });
      } catch {
        return send(res, 200, { currentVersion: APP_VERSION, hasUpdate: false, checked: false, baiduUrl, baiduCode });
      }
    }
    if (req.method === 'GET' && url.pathname === '/api/games') return send(res, 200, { games: games.map(publicGame) });
    if (req.method === 'POST' && url.pathname === '/api/pick-folder') return send(res, 200, { path: await pickFolder() });
    if (req.method === 'POST' && url.pathname === '/api/pick-file') {
      const input = await bodyJson(req);
      return send(res, 200, { path: await pickFile(input.kind) });
    }
    if (req.method === 'POST' && url.pathname === '/api/open-mtool-site') {
      if (process.platform === 'win32') {
        execFile('cmd.exe', ['/c', 'start', '', 'https://mtool.app/'], { windowsHide: true });
      }
      return send(res, 200, { ok: true, url: 'https://mtool.app/' });
    }
    if (req.method === 'POST' && url.pathname === '/api/nds/scan-mtool') {
      const found = scanLocalMtool();
      let autoSelected = '';
      if (found.length) {
        const cfg = readNdsConfig();
        cfg.mtoolPath = found[0];
        autoSelected = found[0];
        writeJson(NDS_CONFIG_FILE, cfg);
      }
      return send(res, 200, { found, autoSelected, config: publicNdsConfig() });
    }
    if (url.pathname === '/api/nds/config') {
      if (req.method === 'GET') return send(res, 200, publicNdsConfig());
      if (req.method === 'POST') {
        const input = await bodyJson(req);
        const cfg = readNdsConfig();
        if ('emulatorPath' in input) {
          const p = String(input.emulatorPath || '').trim();
          if (p) {
            const full = path.resolve(p);
            if (!/\.exe$/i.test(full) || !fs.existsSync(full)) throw new Error('模拟器路径无效，请选择有效的 .exe 程序。');
            cfg.emulatorPath = full;
          } else cfg.emulatorPath = '';
        }
        if ('pspEmulatorPath' in input) {
          const p = String(input.pspEmulatorPath || '').trim();
          if (p) {
            const full = path.resolve(p);
            if (!/\.exe$/i.test(full) || !fs.existsSync(full)) throw new Error('PSP 模拟器路径无效，请选择有效的 .exe 程序。');
            cfg.pspEmulatorPath = full;
          } else cfg.pspEmulatorPath = '';
        }
        if ('gbaEmulatorPath' in input) {
          const p = String(input.gbaEmulatorPath || '').trim();
          if (p) {
            const full = path.resolve(p);
            if (!/\.exe$/i.test(full) || !fs.existsSync(full)) throw new Error('GBA 模拟器路径无效，请选择有效的 .exe 程序。');
            cfg.gbaEmulatorPath = full;
          } else cfg.gbaEmulatorPath = '';
        }
        if ('mtoolPath' in input) {
          const p = String(input.mtoolPath || '').trim();
          if (p) {
            const full = path.resolve(p);
            if (!/\.exe$/i.test(full) || !fs.existsSync(full)) throw new Error('MTool 路径无效，请选择有效的 MTool.exe / Tool.exe。');
            cfg.mtoolPath = full;
          } else cfg.mtoolPath = '';
        }
        if ('cheatDbPath' in input) {
          const p = String(input.cheatDbPath || '').trim();
          if (p) {
            const info = nds.inspectUsrcheatDb(p);
            cfg.cheatDbPath = info.path;
          } else cfg.cheatDbPath = '';
        }
        writeJson(NDS_CONFIG_FILE, cfg);
        return send(res, 200, publicNdsConfig());
      }
      return send(res, 405, { error: '方法不允许。' });
    }
    if (req.method === 'POST' && url.pathname === '/api/games') {
      const input = await bodyJson(req);
      if (typeof input.path !== 'string' || !input.path.trim()) throw new Error('请选择游戏目录或 NDS ROM 文件。');
      let rawPath = path.resolve(input.path.trim());
      if (/\.exe$/i.test(rawPath) && fs.lstatSync(rawPath, { throwIfNoEntry: false })?.isFile()) {
        rawPath = path.dirname(rawPath);
      }
      if (/\.(iso|cso|gba)$/i.test(rawPath) && fs.lstatSync(rawPath, { throwIfNoEntry: false })?.isFile()) {
        const rom = /\.gba$/i.test(rawPath) ? emu.readGbaRom(rawPath) : emu.readPspRom(rawPath);
        const existing = games.find(g => g.engine === rom.engine && (g.romPath || '').toLowerCase() === rom.romPath.toLowerCase());
        if (existing) return send(res, 200, { game: publicGame(existing) });
        const game = {
          id: crypto.randomUUID(),
          dir: rom.dir,
          romPath: rom.romPath,
          name: rom.name,
          engine: rom.engine,
          gameCode: rom.gameCode,
          cheatFileStem: rom.cheatFileStem
        };
        games.push(game);
        writeJson(GAMES_FILE, games);
        return send(res, 200, { game: publicGame(game) });
      }
      if (/\.nds$/i.test(rawPath) && fs.lstatSync(rawPath, { throwIfNoEntry: false })?.isFile()) {
        const rom = nds.readRom(rawPath);
        const existing = games.find(g => g.engine === 'NDS' && (g.romPath || '').toLowerCase() === rom.romPath.toLowerCase());
        if (existing) return send(res, 200, { game: publicGame(existing) });
        const game = {
          id: crypto.randomUUID(),
          dir: rom.dir,
          romPath: rom.romPath,
          name: rom.name,
          romTitle: rom.romTitle,
          engine: 'NDS',
          gameCode: rom.gameCode,
          crc32: rom.crc32,
          crc32Hex: rom.crc32Hex
        };
        games.push(game);
        writeJson(GAMES_FILE, games);
        return send(res, 200, { game: publicGame(game) });
      }
      let found;
      if (input.launchOnly === true) {
        const root = rawPath;
        if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error('游戏目录不存在。');
        const exe = saves.unity(root)?.exe || gameExecutable(root);
        const unity = Boolean(saves.unity(root));
        const classic = !unity ? rmvx.detectClassicEngine(root) : null;
        found = { root, name: path.basename(root), engine: unity ? 'Unity' : (classic?.engine || 'Windows'), launchOnly: true };
      } else {
        try { found = gameFiles(rawPath, true); }
        catch (error) {
          if (!error.message.startsWith('未找到 RPG Maker')) throw error;
          if (fs.lstatSync(rawPath, { throwIfNoEntry: false })?.isDirectory()) {
            const roms = nds.findRomsInDir(rawPath);
            if (roms.length === 1) {
              const rom = nds.readRom(roms[0]);
              const existing = games.find(g => g.engine === 'NDS' && (g.romPath || '').toLowerCase() === rom.romPath.toLowerCase());
              if (existing) return send(res, 200, { game: publicGame(existing) });
              const game = {
                id: crypto.randomUUID(),
                dir: rom.dir,
                romPath: rom.romPath,
                name: rom.name,
                romTitle: rom.romTitle,
                engine: 'NDS',
                gameCode: rom.gameCode,
                crc32: rom.crc32,
                crc32Hex: rom.crc32Hex
              };
              games.push(game);
              writeJson(GAMES_FILE, games);
              return send(res, 200, { game: publicGame(game) });
            }
          }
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
      if (action === 'launch-mtool') {
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        const cfg = readNdsConfig();
        const root = (game.launchOnly || ['RenPy', 'Unreal', 'VXAce', 'VX', 'XP'].includes(game.engine)) ? game.dir : gameFiles(game.dir).root;
        const ueInfo = game.engine === 'Unreal' ? unreal.detect(root) : null;
        const exe = ueInfo ? ueInfo.shippingExe : path.join(root, (game.engine==='Unity' && saves.unity(root)?.exe) || (game.engine==='RenPy' && renpy.detect(root)?.exe) || gameExecutable(root));
        const transFile = findTranslationFile(game);
        const transName = transFile ? path.basename(transFile) : '翻译文件.json';
        // 优先使用 MTool 自动生成的「与工具一同启动.bat」，可一步注入游戏并拉起 MTool
        const batCandidates = ['与工具一同启动.bat', 'LaunchWithTool.bat'];
        const batPath = batCandidates.map(n => path.join(root, n)).find(p => fs.existsSync(p));
        if (batPath) {
          const child = spawn(process.env.ComSpec || 'cmd.exe', ['/c', batPath], { cwd: root, detached: true, stdio: 'ignore', windowsHide: true });
          await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
          child.unref();
          const msg = transFile
            ? `已通过 MTool 注入并启动游戏！若未显示中文，请在 MTool「翻译」页点击「导入翻译」加载 ${transName}（标题界面图片按钮不会翻译，进剧情后看字幕）。`
            : '已通过 MTool 注入并启动游戏！请在 MTool 窗口中开启机翻或导入翻译文件。';
          return send(res, 200, { ok: true, mode: 'bat', exe, transFile, message: msg });
        }
        if (!cfg.mtoolPath || !fs.existsSync(cfg.mtoolPath)) {
          throw new Error('请先在「软件设置」中选择你电脑上的 MTool 主程序（Tool.exe 或 MTool.exe）。');
        }
        const mtoolDir = path.dirname(cfg.mtoolPath);
        const launcherExe = path.join(mtoolDir, 'loaders', 'MToolLauncher.exe');
        const launchTarget = fs.existsSync(launcherExe) ? launcherExe : cfg.mtoolPath;
        const launchArgs = fs.existsSync(launcherExe) ? ['--zh'] : [mtoolDir];
        const child = spawn(launchTarget, launchArgs, { cwd: mtoolDir, detached: true, stdio: 'ignore' });
        await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
        child.unref();
        const msg = transFile
          ? `已打开 MTool！首次运行请把 ${path.basename(exe)} 拖进 MTool 启动游戏，并在「翻译」页导入 ${transName}；以后魔盒会自动一键注入启动。`
          : `已打开 MTool！首次运行请把 ${path.basename(exe)} 拖进 MTool 启动游戏；以后魔盒会自动一键注入启动。`;
        return send(res, 200, { ok: true, mode: 'mtool-gui', exe, transFile, message: msg });
      }
      if (action === 'translation') {
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        const input = await bodyJson(req);
        const p = String(input.path || '').trim();
        if (p) {
          const full = path.resolve(p);
          const st = fs.lstatSync(full, { throwIfNoEntry: false });
          if (!st?.isFile() || st.size > 32 * 1024 * 1024) throw new Error('翻译文件不存在或超过 32 MB 上限。');
          const parsed = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('不是有效的 MTool 翻译 JSON 字典。');
          game.transFile = full;
        } else {
          delete game.transFile;
        }
        writeJson(GAMES_FILE, games);
        enqueue(game.id, { type: 'reloadTranslation' });
        return send(res, 200, { game: publicGame(game) });
      }
      if (action === 'genre') {
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        const input = await bodyJson(req);
        const genre = String(input.genre || '').trim();
        if (!GENRES.has(genre)) throw new Error('无效的玩法分类。');
        game.genre = genre;
        writeJson(GAMES_FILE, games);
        return send(res, 200, { game: publicGame(game) });
      }
      if (action === 'unity-meta') {
        if (req.method !== 'GET') return send(res, 405, { error: '方法不允许。' });
        return send(res, 200, unitymeta.inspectUnityGame(game.dir));
      }
      if (action === 'playerprefs') {
        if (req.method === 'GET') return send(res, 200, await playerprefs.listPlayerPrefs(game.dir));
        if (req.method === 'POST') {
          const input = await bodyJson(req);
          const backupDir = path.join(DATA, 'backups', game.id);
          return send(res, 200, await playerprefs.updatePlayerPref(game.dir, input, backupDir));
        }
        return send(res, 405, { error: '方法不允许。' });
      }
      if (action === 'diagnose') {
        if (req.method !== 'GET') return send(res, 405, { error: '方法不允许。' });
        const helpers = { unreal, renpy, saves };
        const root = (game.launchOnly || ['RenPy', 'Unreal', 'VXAce', 'VX', 'XP'].includes(game.engine)) ? game.dir : gameFiles(game.dir).root;
        let engineDetail = game.engine;
        let exeName = '';
        let saveInfo = '未检测到存档目录';
        let recommend = '可使用「通用内存修改（自动附加）」进行数值修改。';
        const src = snapshots.resolveSaveSource(game, helpers);
        if (game.engine === 'Unity') {
          const isIl2cpp = fs.existsSync(path.join(root, 'GameAssembly.dll'));
          const uInfo = saves.unity(root);
          exeName = uInfo?.exe || '';
          const arch = fs.existsSync(path.join(root, 'UnityCrashHandler64.exe')) ? '64位' : (fs.existsSync(path.join(root, 'UnityCrashHandler32.exe')) ? '32位' : '未知位数');
          const meta = unitymeta.inspectUnityGame(root);
          const metaStatus = meta.backend === 'il2cpp'
            ? (meta.ok ? `IL2CPP 元数据未加密 v${meta.version}（已解析 ${meta.totalTypes} 类 / 核心 ${meta.classes.length} 类）` : `IL2CPP 元数据${meta.encrypted ? '已加密' : '不可读'}`)
            : (meta.backend === 'mono' ? 'Mono (Assembly-CSharp.dll 未混淆)' : '未知后端');
          engineDetail = `Unity ${isIl2cpp ? 'IL2CPP' : 'Mono'} (${arch}) · ${metaStatus}`;
          recommend = isIl2cpp
            ? '建议使用「⚡ 内存修改（自动附加）」+「🔍 展开附近属性」；若有全回想存档可在「存档管理 → 导入外部存档」一键替换。'
            : '建议先尝试「Unity 注册表修改」与存档检测，或使用「⚡ 内存修改（自动附加）」。';
        } else if (game.engine === 'Unreal') {
          const ueInfo = unreal.detect(root);
          exeName = ueInfo ? path.basename(ueInfo.shippingExe) : '';
          const ueList = unreal.listSaves(root);
          const first = ueList.files[0];
          engineDetail = `Unreal Engine${first?.format ? ` (${first.format})` : ''}`;
          recommend = first?.readable
            ? '关闭游戏后可直接在面板使用「虚幻存档可视化修改（智能精选）」，运行中也可直连 Shipping 进程使用内存修改。'
            : '存档暂未识别出明文属性（可能为加密或特殊结构），建议使用「启动并搜索数值（直连 Shipping 进程）」。';
        } else if (game.engine === 'MV' || game.engine === 'MZ') {
          exeName = gameExecutable(root);
          recommend = '点击「挂载桥接」后启动游戏即可实时修改（检测到翻译 JSON 时还会免开 MTool 自动汉化）。';
        } else if (game.engine === 'RenPy') {
          exeName = renpy.detect(root)?.exe || '';
          recommend = '点击「挂载修改脚本」后启动游戏，按 F8 / Shift+G 打开浮窗。';
        } else if (['VXAce', 'VX', 'XP'].includes(game.engine)) {
          exeName = gameExecutable(root);
          recommend = '退出游戏后直接使用面板离线修改 Ruby Marshal 存档，或使用通用内存修改器。';
        } else if (['NDS', 'PSP', 'GBA'].includes(game.engine)) {
          exeName = path.basename(game.romPath || game.dir);
          recommend = '在面板勾选金手指并点击「同步金手指到模拟器」，再启动模拟器开启即可。';
        } else {
          try { exeName = gameExecutable(root); } catch {}
          recommend = '可使用「🌐 通过 MTool 启动」与「⚡ 内存修改（自动附加）」。';
        }
        let saveCount = 0;
        let saveSample = '';
        if (src.dir && fs.existsSync(src.dir)) {
          try {
            const list = fs.readdirSync(src.dir, { withFileTypes: true }).filter(e => e.isFile() && src.filter(e.name));
            saveCount = list.length;
            saveSample = list.slice(0, 5).map(e => e.name).join(', ');
            saveInfo = `${src.dir}（共 ${saveCount} 个文件${saveSample ? '：' + saveSample : ''}）`;
          } catch { saveInfo = src.dir; }
        }
        const transFile = findTranslationFile(game);
        let transInfo = '未检测到';
        if (transFile && fs.existsSync(transFile)) {
          const mb = (fs.statSync(transFile).size / 1024 / 1024).toFixed(1);
          transInfo = `${path.basename(transFile)}（${mb} MB）`;
        }
        const lines = [
          `【AGY Box ${APP_VERSION} 游戏体检报告】`,
          `游戏名称：${game.name}`,
          `引擎识别：${engineDetail}`,
          `主程序/ROM：${exeName || '未知'}`,
          `游戏目录：${game.dir}`,
          `存档目录：${saveInfo}`,
          `翻译文件：${transInfo}`,
          `推荐方案：${recommend}`
        ];
        return send(res, 200, {
          ok: true,
          version: APP_VERSION,
          engine: engineDetail,
          exe: exeName,
          saveDir: src.dir || '',
          saveCount,
          transFile: transFile || '',
          recommend,
          reportText: lines.join('\n')
        });
      }
      if (action === 'snapshots') {
        const sub = parts[4] || '';
        const helpers = { unreal, renpy, saves };
        if (req.method === 'GET' && !sub) return send(res, 200, snapshots.listSnapshots(DATA, game, helpers));
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        if (!sub) return send(res, 200, snapshots.createSnapshot(DATA, game, helpers, await bodyJson(req)));
        if (sub === 'restore') {
          const { snapshotId } = await bodyJson(req);
          return send(res, 200, snapshots.restoreSnapshot(DATA, game, helpers, snapshotId));
        }
        if (sub === 'delete') {
          const { snapshotId } = await bodyJson(req);
          return send(res, 200, snapshots.deleteSnapshot(DATA, game.id, snapshotId));
        }
        if (sub === 'import') {
          const { sourcePath } = await bodyJson(req);
          return send(res, 200, snapshots.importSaveFiles(DATA, game, helpers, sourcePath));
        }
        return send(res, 404, { error: '接口不存在。' });
      }
      if (['VXAce', 'VX', 'XP'].includes(game.engine) && action === 'rmvx') {
        if (req.method === 'GET') {
          const saveId = url.searchParams.get('id');
          if (saveId) return send(res, 200, rmvx.inspectSave(game.dir, saveId));
          return send(res, 200, rmvx.listSaves(game.dir));
        }
        if (req.method === 'POST') return send(res, 200, rmvx.updateSave(game.dir, await bodyJson(req)));
        return send(res, 405, { error: '方法不允许。' });
      }
      if (['VXAce', 'VX', 'XP'].includes(game.engine) && !['state','launch','numbers','saves','remove'].includes(action))
        throw new Error('RPG Maker VX/XP 游戏请使用存档修改或通用内存修改面板。');
      if ((game.engine === 'PSP' || game.engine === 'GBA') && action === 'emu') {
        const sub = parts[4] || '';
        if (req.method === 'GET' && !sub) {
          return send(res, 200, { game: publicGame(game), config: publicNdsConfig(), cheats: readEmuCheats(game.id) });
        }
        if (req.method === 'GET' && sub === 'export') {
          const cheats = readEmuCheats(game.id);
          const ext = game.engine === 'PSP' ? 'ini' : 'cht';
          const content = game.engine === 'PSP' ? emu.formatPspIni(game, cheats) : emu.formatGbaCht(cheats);
          return send(res, 200, { fileName: `${game.cheatFileStem || game.name}.${ext}`, content });
        }
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        if (sub === 'toggle') {
          const { id: cid, enabled } = await bodyJson(req);
          const list = readEmuCheats(game.id);
          const hit = list.find(c => c.id === cid);
          if (!hit) throw new Error('找不到对应金手指。');
          hit.enabled = !!enabled;
          writeJson(emuCheatFile(game.id), list);
          return send(res, 200, { game: publicGame(game), cheats: list });
        }
        if (sub === 'custom') {
          const input = await bodyJson(req);
          const name = String(input.name || '').trim();
          if (!name || name.length > 120) throw new Error('请输入 1–120 字的金手指名称。');
          const codes = game.engine === 'PSP' ? emu.normalizePspCodes(input.codes) : emu.normalizeGbaCodes(input.codes);
          const list = readEmuCheats(game.id);
          list.unshift({ id: 'emu-' + crypto.randomUUID().slice(0, 8), name, codes, enabled: input.enabled !== false });
          writeJson(emuCheatFile(game.id), list);
          return send(res, 200, { game: publicGame(game), cheats: list });
        }
        if (sub === 'batch' && game.engine === 'PSP') {
          const { text } = await bodyJson(req);
          const parsed = emu.parseCwCheatBatch(text);
          if (!parsed.length) throw new Error('未识别到有效的 CWCheat 代码块（需包含 _C1 / _C0 与 _L 行）。');
          const list = readEmuCheats(game.id);
          for (const item of parsed) {
            list.push({ id: 'emu-' + crypto.randomUUID().slice(0, 8), ...item });
          }
          writeJson(emuCheatFile(game.id), list);
          return send(res, 200, { game: publicGame(game), added: parsed.length, cheats: list });
        }
        if (sub === 'delete-custom') {
          const { id: cid } = await bodyJson(req);
          const list = readEmuCheats(game.id).filter(c => c.id !== cid);
          writeJson(emuCheatFile(game.id), list);
          return send(res, 200, { game: publicGame(game), cheats: list });
        }
        if (sub === 'sync') {
          const cfg = readNdsConfig();
          const list = readEmuCheats(game.id);
          const result = game.engine === 'PSP'
            ? emu.syncPspCheats(game, list, cfg.pspEmulatorPath)
            : emu.syncGbaCheats(game, list);
          return send(res, 200, result);
        }
        return send(res, 404, { error: '接口不存在。' });
      }
      if ((game.engine === 'PSP' || game.engine === 'GBA') && !['state','launch','saves','remove'].includes(action))
        throw new Error('掌机游戏请使用金手指面板操作。');
      if (game.engine === 'Electron' && action === 'electron-save') {
        if (req.method === 'GET') {
          const saveId = url.searchParams.get('id');
          if (saveId) return send(res, 200, electronSave.inspectSave(game.dir, saveId));
          return send(res, 200, electronSave.listSaves(game.dir));
        }
        if (req.method === 'POST') return send(res, 200, electronSave.updateSave(game.dir, await bodyJson(req)));
        return send(res, 405, { error: '方法不允许。' });
      }
      if (game.engine === 'Unreal' && action === 'unreal') {
        if (req.method === 'GET') {
          const saveId = url.searchParams.get('id');
          if (saveId) return send(res, 200, unreal.inspectSave(game.dir, saveId));
          return send(res, 200, unreal.listSaves(game.dir));
        }
        if (req.method === 'POST') return send(res, 200, unreal.updateSave(game.dir, await bodyJson(req)));
        return send(res, 405, { error: '方法不允许。' });
      }
      if (game.engine === 'Unreal' && !['state','launch','numbers','saves','remove'].includes(action))
        throw new Error('虚幻引擎游戏请使用虚幻存档或通用内存修改面板。');
      if (game.engine === 'RenPy' && action === 'renpy') {
        if (req.method === 'GET') {
          return send(res, 200, { game: publicGame(game), installed: renpy.isInstalled(game.dir), options: readRenpyOptions(game.id) });
        }
        if (req.method === 'POST') {
          const opts = renpy.normalizeOptions(await bodyJson(req));
          writeJson(renpyConfigFile(game.id), opts);
          if (renpy.isInstalled(game.dir)) renpy.mount(game.dir, opts);
          return send(res, 200, { game: publicGame(game), installed: renpy.isInstalled(game.dir), options: opts });
        }
        return send(res, 405, { error: '方法不允许。' });
      }
      if (game.engine === 'RenPy' && !['state','mount','unmount','launch','numbers','saves','remove'].includes(action))
        throw new Error('Ren\'Py 游戏请使用 Ren\'Py 修改面板操作。');
      if (game.engine === 'NDS' && action === 'nds') {
        const sub = parts[4] || '';
        if (req.method === 'GET' && !sub) {
          return send(res, 200, { game: publicGame(game), config: publicNdsConfig(), ...buildNdsCheats(game) });
        }
        if (req.method === 'GET' && sub === 'export') {
          const fmt = url.searchParams.get('format') === 'dct' ? 'dct' : 'mch';
          const { cheats } = buildNdsCheats(game);
          const stem = path.basename(game.romPath || game.name, path.extname(game.romPath || '.nds'));
          const content = fmt === 'dct' ? nds.formatDeSmuME(cheats) : nds.formatMelonDS(cheats);
          return send(res, 200, { fileName: `${stem}.${fmt}`, content });
        }
        if (req.method !== 'POST') return send(res, 405, { error: '方法不允许。' });
        if (sub === 'toggle') {
          const { id: cheatId, enabled } = await bodyJson(req);
          if (typeof cheatId !== 'string' || !cheatId) throw new Error('金手指编号无效。');
          const { cheats } = buildNdsCheats(game);
          const target = cheats.find(c => c.id === cheatId);
          if (!target) throw new Error('找不到对应的金手指项。');
          const saved = readNdsState(game.id);
          const nextEnabled = !!enabled;
          if (target.source === 'custom') {
            const item = saved.customCheats.find(c => c.id === cheatId);
            if (item) item.enabled = nextEnabled;
          } else {
            const en = new Set(saved.enabledIds);
            const dis = new Set(saved.disabledIds);
            if (nextEnabled) {
              if (target.oneHot) {
                for (const sibling of cheats) {
                  if (sibling.source === 'db' && sibling.folder === target.folder && sibling.id !== target.id) {
                    en.delete(sibling.id);
                    dis.add(sibling.id);
                  }
                }
              }
              en.add(cheatId);
              dis.delete(cheatId);
            } else {
              en.delete(cheatId);
              dis.add(cheatId);
            }
            saved.enabledIds = [...en];
            saved.disabledIds = [...dis];
          }
          writeJson(ndsCheatFile(game.id), saved);
          return send(res, 200, { game: publicGame(game), ...buildNdsCheats(game) });
        }
        if (sub === 'custom') {
          const input = await bodyJson(req);
          const name = String(input.name || '').trim();
          if (!name || name.length > 120) throw new Error('请输入 1–120 字的金手指名称。');
          const folder = String(input.folder || '自定义金手指').trim().slice(0, 60) || '自定义金手指';
          const note = String(input.note || '').trim().slice(0, 300);
          const codes = nds.normalizeCodes(input.codes);
          const saved = readNdsState(game.id);
          const existing = input.id ? saved.customCheats.find(c => c.id === input.id) : null;
          if (existing) {
            existing.name = name;
            existing.folder = folder;
            existing.note = note;
            existing.codes = codes;
            if ('enabled' in input) existing.enabled = !!input.enabled;
          } else {
            saved.customCheats.unshift({
              id: 'custom-' + crypto.randomUUID().slice(0, 8),
              folder,
              name,
              note,
              codes,
              enabled: input.enabled !== false
            });
          }
          writeJson(ndsCheatFile(game.id), saved);
          return send(res, 200, { game: publicGame(game), ...buildNdsCheats(game) });
        }
        if (sub === 'delete-custom') {
          const { id: cheatId } = await bodyJson(req);
          const saved = readNdsState(game.id);
          saved.customCheats = saved.customCheats.filter(c => c.id !== cheatId);
          writeJson(ndsCheatFile(game.id), saved);
          return send(res, 200, { game: publicGame(game), ...buildNdsCheats(game) });
        }
        if (sub === 'sync') {
          const input = await bodyJson(req);
          const cfg = readNdsConfig();
          const { cheats } = buildNdsCheats(game);
          const preferred = input.format === 'desmume' || input.format === 'melonds' ? input.format : undefined;
          const result = nds.syncCheatsToEmulator(game, cheats, cfg.emulatorPath, preferred);
          return send(res, 200, result);
        }
        return send(res, 404, { error: '接口不存在。' });
      }
      if (game.engine === 'NDS' && !['state','launch','saves','remove'].includes(action))
        throw new Error('NDS 游戏请使用金手指面板操作。');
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
        const src = snapshots.resolveSaveSource(game, { unreal, renpy, saves });
        const dir = src.dir || game.dir;
        if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw Error('未找到默认 save 文件夹，请先在游戏中存档或检查自定义存档路径。');
        execFile(path.join(process.env.SystemRoot,'explorer.exe'),[dir]);
        return send(res,200,{ok:true});
      }
      if (action === 'mount') {
        if (game.engine === 'RenPy') renpy.mount(game.dir, readRenpyOptions(game.id));
        else mount(game);
        return send(res, 200, { ok: true });
      }
      if (action === 'unmount') {
        if (game.engine === 'RenPy') renpy.unmount(game.dir);
        else unmount(game);
        return send(res, 200, { ok: true });
      }
      if (action === 'launch' || action === 'numbers') { await launch(game,action === 'numbers'); return send(res, 200, { ok: true }); }
      if (action === 'remove') {
        if (installed(game)) {
          if (game.engine === 'RenPy') renpy.unmount(game.dir);
          else unmount(game);
        }
        games = games.filter(g => g.id !== game.id);
        writeJson(GAMES_FILE, games);
        sessions.delete(game.id); queues.delete(game.id);
        try { fs.unlinkSync(configFile(game.id)); } catch {}
        try { fs.unlinkSync(ndsCheatFile(game.id)); } catch {}
        try { fs.unlinkSync(emuCheatFile(game.id)); } catch {}
        try { fs.unlinkSync(renpyConfigFile(game.id)); } catch {}
        try { snapshots.purgeGameSnapshots(DATA, game.id); } catch {}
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
        if (!command || typeof command !== 'object' || !['gold','heal','actor','item','variable','switch','switchAll','transfer'].includes(command.type)) throw new Error('未知修改命令。');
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
      if (req.method === 'GET' && parts[2] === 'translation') {
        const id = url.searchParams.get('gameId');
        const s = sessions.get(id);
        if (!s || s.session !== url.searchParams.get('session')) throw new Error('桥接会话已失效。');
        const game = requireGame(id);
        const file = findTranslationFile(game);
        if (!file) return send(res, 200, { found: false, map: {} });
        const st = fs.lstatSync(file, { throwIfNoEntry: false });
        if (!st?.isFile() || st.size > 32 * 1024 * 1024) return send(res, 200, { found: false, map: {} });
        try {
          const parsed = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return send(res, 200, { found: false, map: {} });
          return send(res, 200, { found: true, fileName: path.basename(file), map: parsed });
        } catch {
          return send(res, 200, { found: false, map: {} });
        }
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
