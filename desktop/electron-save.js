'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MAX_SAVE_BYTES = 16 * 1024 * 1024;
const SKIP_FILES = /^(package|tsconfig|jsconfig|manifest|vk_swiftshader_icd|preferences|local state|stable-save-profile.*|window-state.*|settings?\.backup.*|crash.*)$/i;
const CORE_RE = /(money|gold|cash|coin|yen|credit|currency|gem|diamond|token|point|pts|score|hp|health|maxhp|mp|mana|sp|stamina|energy|hunger|thirst|fatigue|stress|sanity|xp|exp|level|lv|atk|attack|def|defense|str|agi|int|luk|spd|speed|affinity|favor|affection|love|trust|rep|reputation|unlock|gallery|cg|cheat|god|invinc)/i;

function norm(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function readAsarPackageInfo(gameDir) {
  const asar = path.join(gameDir, 'resources', 'app.asar');
  if (!fs.existsSync(asar)) {
    const pkgPath = path.join(gameDir, 'resources', 'app', 'package.json');
    if (fs.existsSync(pkgPath)) {
      try { return JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch {}
    }
    return null;
  }
  let fd = null;
  try {
    fd = fs.openSync(asar, 'r');
    const hdr = Buffer.alloc(16);
    if (fs.readSync(fd, hdr, 0, 16, 0) !== 16) return null;
    const jsonLen = hdr.readUInt32LE(12);
    if (!jsonLen || jsonLen > 8 * 1024 * 1024) return null;
    const jbuf = Buffer.alloc(jsonLen);
    fs.readSync(fd, jbuf, 0, jsonLen, 16);
    const meta = JSON.parse(jbuf.toString('utf8'));
    const pkg = meta && meta.files && meta.files['package.json'];
    if (!pkg || !pkg.size || pkg.size > 1024 * 1024) return null;
    const base = 16 + ((jsonLen + 3) & ~3);
    const pbuf = Buffer.alloc(pkg.size);
    fs.readSync(fd, pbuf, 0, pkg.size, base + Number(pkg.offset));
    return JSON.parse(pbuf.toString('utf8'));
  } catch {
    return null;
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch {}
  }
}

function candidateDirs(gameDir) {
  const appData = process.env.APPDATA || '';
  const pkg = readAsarPackageInfo(gameDir);
  const tokens = new Set();
  const addTok = v => {
    const n = norm(v);
    if (n && n.length >= 3) tokens.add(n);
  };
  if (pkg) {
    addTok(pkg.name);
    addTok(pkg.productName);
    addTok(pkg.build && pkg.build.productName);
  }
  addTok(path.basename(gameDir).replace(/[-_ ]*(v?\d+(\.\d+)*|x64|x86|win|windows|compressed|portable|release)+/gi, ''));
  try {
    const exe = fs.readdirSync(gameDir).find(f => /\.exe$/i.test(f) && !/(unins|crash|update|helper)/i.test(f));
    if (exe) addTok(path.basename(exe, '.exe'));
  } catch {}

  const dirs = [];
  const seen = new Set();
  const addDir = d => {
    if (!d) return;
    const r = path.resolve(d);
    const k = r.toLowerCase();
    if (seen.has(k)) return;
    try {
      if (fs.existsSync(r) && fs.statSync(r).isDirectory()) {
        seen.add(k);
        dirs.push(r);
      }
    } catch {}
  };

  if (appData && fs.existsSync(appData)) {
    try {
      for (const entry of fs.readdirSync(appData, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dn = norm(entry.name);
        for (const t of tokens) {
          if (dn === t || (t.length >= 5 && (dn.includes(t) || t.includes(dn)))) {
            addDir(path.join(appData, entry.name));
            break;
          }
        }
      }
    } catch {}
  }
  for (const sub of ['', 'save', 'saves', 'SaveData', 'userdata']) {
    addDir(sub ? path.join(gameDir, sub) : gameDir);
  }
  return dirs;
}

function isEditableJsonFile(filePath) {
  const base = path.basename(filePath, path.extname(filePath));
  if (SKIP_FILES.test(base)) return false;
  if (/\.(bak|tmp|agy)$/i.test(base)) return false;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 2 || st.size > MAX_SAVE_BYTES) return false;
    const raw = fs.readFileSync(filePath, 'utf8');
    const obj = JSON.parse(raw);
    return obj && typeof obj === 'object' && !Array.isArray(obj);
  } catch {
    return false;
  }
}

function listSaves(gameDir) {
  const dirs = candidateDirs(gameDir);
  const saves = [];
  const seen = new Set();
  for (const dir of dirs) {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isFile() || !/\.json$/i.test(e.name)) continue;
      if (/\.bak\.json$/i.test(e.name) || /\.pre-.*\.json$/i.test(e.name)) continue;
      const full = path.join(dir, e.name);
      const key = full.toLowerCase();
      if (seen.has(key)) continue;
      if (!isEditableJsonFile(full)) continue;
      seen.add(key);
      const st = fs.statSync(full);
      saves.push({
        id: full,
        name: e.name,
        dir,
        size: st.size,
        mtime: st.mtimeMs
      });
    }
  }
  saves.sort((a, b) => {
    const aSave = /save/i.test(a.name) ? 1 : 0;
    const bSave = /save/i.test(b.name) ? 1 : 0;
    if (aSave !== bSave) return bSave - aSave;
    return b.mtime - a.mtime;
  });
  return {
    saves: saves.map(s => ({ id: s.id, name: s.name, dir: s.dir, size: s.size, mtime: s.mtime })),
    primaryDir: saves[0] ? saves[0].dir : (dirs[0] || '')
  };
}

function flattenFields(obj, prefix = '', depth = 0, out = []) {
  if (depth > 4 || !obj || typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    if (out.length >= 600) break;
    if (k === '_saveMeta' || k.startsWith('__')) continue;
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'number' && Number.isFinite(v)) {
      out.push({ path: fullKey, key: k, type: 'number', value: v, core: CORE_RE.test(fullKey) });
    } else if (typeof v === 'boolean') {
      out.push({ path: fullKey, key: k, type: 'boolean', value: v, core: CORE_RE.test(fullKey) });
    } else if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      flattenFields(v, fullKey, depth + 1, out);
    }
  }
  return out;
}

function assertAllowedPath(gameDir, filePath) {
  const { saves } = listSaves(gameDir);
  const hit = saves.find(s => path.resolve(s.id).toLowerCase() === path.resolve(String(filePath || '')).toLowerCase());
  if (!hit) throw new Error('未找到对应的 JSON 存档文件，请点击「重新检测」。');
  return hit.id;
}

function inspectSave(gameDir, filePath) {
  const target = assertAllowedPath(gameDir, filePath);
  const raw = fs.readFileSync(target, 'utf8');
  const data = JSON.parse(raw);
  const fields = flattenFields(data);
  fields.sort((a, b) => (b.core - a.core) || a.path.localeCompare(b.path));
  return {
    id: target,
    name: path.basename(target),
    dir: path.dirname(target),
    totalFields: fields.length,
    coreCount: fields.filter(f => f.core).length,
    hasSaveMeta: !!(data && typeof data._saveMeta === 'object' && data._saveMeta !== null),
    fields
  };
}

function setByPath(obj, dotPath, value) {
  const parts = String(dotPath || '').split('.');
  if (!parts.length || parts.some(p => !p || p === '__proto__' || p === 'constructor' || p === 'prototype')) {
    throw new Error('非法的字段路径。');
  }
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (!cur || typeof cur[parts[i]] !== 'object' || cur[parts[i]] === null) {
      throw new Error(`找不到字段路径：${dotPath}`);
    }
    cur = cur[parts[i]];
  }
  const leaf = parts[parts.length - 1];
  if (!Object.prototype.hasOwnProperty.call(cur, leaf)) {
    throw new Error(`找不到字段：${dotPath}`);
  }
  const oldVal = cur[leaf];
  if (typeof oldVal === 'number') {
    const n = Number(value);
    if (!Number.isFinite(n)) throw new Error(`字段 ${dotPath} 必须是有效数字。`);
    cur[leaf] = n;
  } else if (typeof oldVal === 'boolean') {
    cur[leaf] = !!value;
  } else {
    throw new Error(`字段 ${dotPath} 不是数字或开关类型。`);
  }
}

function isGameRunning(gameDir) {
  try {
    const exe = fs.readdirSync(gameDir).find(f => /\.exe$/i.test(f) && !/(unins|crash|update|helper)/i.test(f));
    if (!exe) return false;
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/NH'], { encoding: 'utf8', windowsHide: true });
    return out.toLowerCase().includes(exe.toLowerCase());
  } catch {
    return false;
  }
}

function updateSave(gameDir, body) {
  if (isGameRunning(gameDir)) {
    throw new Error('检测到游戏正在运行！请先完全关闭游戏再保存，防止退出时被游戏自动覆盖。');
  }
  const target = assertAllowedPath(gameDir, body && body.id);
  const changes = Array.isArray(body && body.changes) ? body.changes : [];
  if (!changes.length) throw new Error('没有需要保存的修改。');

  const raw = fs.readFileSync(target, 'utf8');
  const data = JSON.parse(raw);
  for (const ch of changes) setByPath(data, ch.path, ch.value);

  // Bump Electron _saveMeta.updatedAt so stale-write guards (e.g. Dead Extraction) accept our edit.
  if (data && typeof data._saveMeta === 'object' && data._saveMeta !== null) {
    data._saveMeta.updatedAt = Math.max(Date.now(), Number(data._saveMeta.updatedAt || 0) + 1);
  }

  const backupPath = `${target}.agy.bak`;
  if (!fs.existsSync(backupPath)) fs.copyFileSync(target, backupPath);

  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, target);

  // Keep game's own .bak in sync so crash-recovery cannot roll back our edit.
  const gameBak = `${target}.bak`;
  if (fs.existsSync(gameBak)) {
    try { fs.copyFileSync(target, gameBak); } catch {}
  }

  return { ok: true, id: target, backup: backupPath, changed: changes.length };
}

module.exports = { listSaves, inspectSave, updateSave, readAsarPackageInfo };
