'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 200;

function resolveSaveSource(game, helpers) {
  const dir = path.resolve(game.dir);
  if (game.engine === 'MV' || game.engine === 'MZ') {
    const sub = game.engine === 'MV' ? path.join(dir, 'www', 'save') : path.join(dir, 'save');
    if (fs.lstatSync(sub, { throwIfNoEntry: false })?.isDirectory()) return { dir: sub, filter: () => true };
    return { dir: null, filter: () => true };
  }
  if (game.engine === 'Unreal') {
    const dirs = helpers.unreal.findSaveDirs(dir);
    return { dir: dirs[0] || null, filter: n => /\.sav$/i.test(n) };
  }
  if (game.engine === 'Unity' && helpers.saves?.locations) {
    const loc = helpers.saves.locations(game);
    const dirs = [...loc.dirs];
    // Prefer subdirectories containing actual save files (e.g. SteamID folder under LocalLow)
    const withFiles = dirs.filter(d => {
      try {
        return fs.readdirSync(d, { withFileTypes: true }).some(e => e.isFile() && /\.(sav|dofsav|save|dat|json|es3|gd)$/i.test(e.name));
      } catch { return false; }
    });
    const best = withFiles[0] || dirs.find(d => /LocalLow/i.test(d)) || dirs[0] || null;
    return { dir: best, filter: n => !/\.(bak|tmp|log)$/i.test(n) };
  }
  if (game.engine === 'RenPy') {
    const d = helpers.renpy.findSavesDir(dir);
    return { dir: fs.lstatSync(d, { throwIfNoEntry: false })?.isDirectory() ? d : null, filter: n => /\.(save|lt)$/i.test(n) || n === 'persistent' };
  }
  if (['VXAce', 'VX', 'XP'].includes(game.engine)) {
    const sub = path.join(dir, 'Save');
    const target = fs.lstatSync(sub, { throwIfNoEntry: false })?.isDirectory() ? sub : dir;
    return { dir: target, filter: n => /^save.*\.(rvdata2|rvdata|rxdata)$/i.test(n) };
  }
  if (['NDS', 'PSP', 'GBA'].includes(game.engine)) {
    return { dir, filter: n => /\.(sav|dsv|srm|sgm|sv\d|dst)$/i.test(n) };
  }
  for (const name of ['SaveData', 'Save', 'save', 'saves']) {
    const cand = path.join(dir, name);
    if (fs.lstatSync(cand, { throwIfNoEntry: false })?.isDirectory()) return { dir: cand, filter: () => true };
  }
  return { dir: null, filter: () => true };
}

function snapRoot(dataDir, gameId) {
  return path.join(dataDir, 'snapshots', gameId);
}

function listSnapshots(dataDir, game, helpers) {
  const source = resolveSaveSource(game, helpers);
  const root = snapRoot(dataDir, game.id);
  const list = [];
  if (fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const metaPath = path.join(root, e.name, 'meta.json');
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (meta && meta.id) list.push(meta);
      } catch {}
    }
  }
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  return { sourceDir: source.dir, snapshots: list };
}

function createSnapshot(dataDir, game, helpers, input = {}) {
  const source = resolveSaveSource(game, helpers);
  if (!source.dir || !fs.existsSync(source.dir)) {
    throw new Error('未找到该游戏的存档目录，请先在游戏内保存一次进度。');
  }
  const entries = fs.readdirSync(source.dir, { withFileTypes: true })
    .filter(e => e.isFile() && !/\.(bak|tmp)$/i.test(e.name) && source.filter(e.name));
  if (!entries.length) throw new Error('存档目录中没有找到可备份的存档文件。');
  if (entries.length > MAX_FILES) throw new Error(`存档文件过多（超过 ${MAX_FILES} 个），暂不支持自动快照。`);

  let totalBytes = 0;
  for (const e of entries) {
    const st = fs.lstatSync(path.join(source.dir, e.name));
    totalBytes += st.size;
  }
  if (totalBytes > MAX_SNAPSHOT_BYTES) throw new Error('存档总大小超过 64 MB 上限，无法创建快照。');

  const id = 'snap-' + Date.now() + '-' + crypto.randomUUID().slice(0, 6);
  const name = String(input.name || '').trim().slice(0, 80) || `存档快照 ${new Date().toLocaleString()}`;
  const note = String(input.note || '').trim().slice(0, 200);
  const destDir = path.join(snapRoot(dataDir, game.id), id);
  const filesDir = path.join(destDir, 'files');
  fs.mkdirSync(filesDir, { recursive: true });

  const fileNames = [];
  for (const e of entries) {
    fs.copyFileSync(path.join(source.dir, e.name), path.join(filesDir, e.name));
    fileNames.push(e.name);
  }
  const meta = {
    id,
    name,
    note,
    createdAt: Date.now(),
    sourceDir: source.dir,
    fileCount: fileNames.length,
    totalBytes,
    files: fileNames
  };
  fs.writeFileSync(path.join(destDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

function restoreSnapshot(dataDir, game, helpers, snapshotId) {
  if (typeof snapshotId !== 'string' || !/^snap-[a-z0-9-]+$/i.test(snapshotId)) throw new Error('无效的快照 ID。');
  const destDir = path.join(snapRoot(dataDir, game.id), snapshotId);
  const metaPath = path.join(destDir, 'meta.json');
  if (!fs.existsSync(metaPath)) throw new Error('找不到对应的存档快照。');
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const targetDir = meta.sourceDir || resolveSaveSource(game, helpers).dir;
  if (!targetDir) throw new Error('无法确定存档还原目录。');
  fs.mkdirSync(targetDir, { recursive: true });

  // Auto safety backup of current saves before overwriting
  let autoBackup = null;
  try {
    autoBackup = createSnapshot(dataDir, game, helpers, {
      name: `还原前自动备份 (${meta.name})`,
      note: '还原快照前由绅士魔盒自动创建'
    });
  } catch {}

  const filesDir = path.join(destDir, 'files');
  let restored = 0;
  for (const name of (meta.files || [])) {
    const src = path.join(filesDir, name);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(targetDir, name);
    const tmp = `${dst}.${process.pid}.tmp`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, dst);
    restored++;
  }
  return { ok: true, restored, targetDir, autoBackup };
}

function deleteSnapshot(dataDir, gameId, snapshotId) {
  if (typeof snapshotId !== 'string' || !/^snap-[a-z0-9-]+$/i.test(snapshotId)) throw new Error('无效的快照 ID。');
  const destDir = path.join(snapRoot(dataDir, gameId), snapshotId);
  if (fs.existsSync(destDir)) fs.rmSync(destDir, { recursive: true, force: true });
  return { ok: true };
}

function collectImportFiles(sourcePath) {
  const full = path.resolve(String(sourcePath || '').trim());
  const st = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!st) throw new Error('选择的存档文件或文件夹不存在。');
  if (st.isFile()) return [{ src: full, name: path.basename(full), size: st.size }];
  if (!st.isDirectory()) throw new Error('请选择有效的存档文件或文件夹。');

  const skipRe = /\.(txt|md|url|jpg|jpeg|png|webp|zip|rar|7z|exe|dll|bat)$/i;
  let dir = full;
  let entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && !skipRe.test(e.name));
  // Unwrap single nested folder (common in extracted full-CG save packs)
  if (!entries.length) {
    const subDirs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.'));
    if (subDirs.length === 1) {
      dir = path.join(dir, subDirs[0].name);
      entries = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isFile() && !skipRe.test(e.name));
    }
  }
  if (!entries.length) throw new Error('所选文件夹中没有找到可导入的存档文件。');
  if (entries.length > MAX_FILES) throw new Error(`待导入文件过多（超过 ${MAX_FILES} 个），请确认选择的是存档目录。`);
  return entries.map(e => {
    const p = path.join(dir, e.name);
    return { src: p, name: e.name, size: fs.lstatSync(p).size };
  });
}

function importSaveFiles(dataDir, game, helpers, sourcePath) {
  const source = resolveSaveSource(game, helpers);
  if (!source.dir) {
    throw new Error('未能自动定位该游戏的存档目录。请先启动游戏并手动保存一次进度，再重试导入。');
  }
  const files = collectImportFiles(sourcePath);
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  if (totalBytes > MAX_SNAPSHOT_BYTES) throw new Error('待导入存档总大小超过 64 MB 上限。');

  fs.mkdirSync(source.dir, { recursive: true });
  let autoBackup = null;
  try {
    autoBackup = createSnapshot(dataDir, game, helpers, {
      name: '导入外部存档前自动备份',
      note: `导入 ${files.length} 个文件前自动创建`
    });
  } catch {}

  const imported = [];
  for (const f of files) {
    const dst = path.join(source.dir, f.name);
    const tmp = `${dst}.${process.pid}.tmp`;
    fs.copyFileSync(f.src, tmp);
    fs.renameSync(tmp, dst);
    imported.push(f.name);
  }
  return { ok: true, targetDir: source.dir, importedCount: imported.length, files: imported, autoBackup };
}

function purgeGameSnapshots(dataDir, gameId) {
  const root = snapRoot(dataDir, gameId);
  if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
}

module.exports = {
  resolveSaveSource,
  listSnapshots,
  createSnapshot,
  restoreSnapshot,
  deleteSnapshot,
  importSaveFiles,
  purgeGameSnapshots
};
