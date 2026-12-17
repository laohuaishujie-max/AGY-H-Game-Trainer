'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MOD_RPY = 'zz_agy_trainer.rpy';
const MOD_RPYC = 'zz_agy_trainer.rpyc';

const DEFAULT_OPTIONS = {
  developer: true,
  console: true,
  skipUnseen: true,
  rollback: true,
  inGameMenu: true
};

function findExe(root) {
  const skip = new Set(['python.exe', 'pythonw.exe', 'zsync.exe', 'zsyncmake.exe', 'dxwebsetup.exe']);
  const exes = fs.readdirSync(root, { withFileTypes: true })
    .filter(e => e.isFile() && /\.exe$/i.test(e.name) && !skip.has(e.name.toLowerCase()))
    .map(e => e.name);
  if (!exes.length) return '';
  const non32 = exes.find(n => !/-32\.exe$/i.test(n));
  return non32 || exes[0];
}

function readOptionsTitle(gameDir) {
  const optPath = path.join(gameDir, 'options.rpy');
  const stat = fs.lstatSync(optPath, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 512 * 1024) return '';
  try {
    const text = fs.readFileSync(optPath, 'utf8');
    const m = /config\.name\s*=\s*(?:_\(\s*)?["']([^"'\r\n]{1,120})["']/.exec(text);
    return m ? m[1].trim() : '';
  } catch {
    return '';
  }
}

function detect(root) {
  const full = path.resolve(root);
  const gameDir = path.join(full, 'game');
  const renpyDir = path.join(full, 'renpy');
  if (!fs.lstatSync(gameDir, { throwIfNoEntry: false })?.isDirectory()) return null;
  if (!fs.lstatSync(renpyDir, { throwIfNoEntry: false })?.isDirectory()) return null;
  const exe = findExe(full);
  if (!exe) return null;
  const title = readOptionsTitle(gameDir);
  return {
    root: full,
    exe,
    name: title || path.basename(full),
    engine: 'RenPy'
  };
}

function modPaths(root) {
  const gameDir = path.join(path.resolve(root), 'game');
  return {
    gameDir,
    rpy: path.join(gameDir, MOD_RPY),
    rpyc: path.join(gameDir, MOD_RPYC)
  };
}

function isInstalled(root) {
  try { return fs.existsSync(modPaths(root).rpy); }
  catch { return false; }
}

function normalizeOptions(input = {}) {
  return {
    developer: input.developer !== undefined ? !!input.developer : DEFAULT_OPTIONS.developer,
    console: input.console !== undefined ? !!input.console : DEFAULT_OPTIONS.console,
    skipUnseen: input.skipUnseen !== undefined ? !!input.skipUnseen : DEFAULT_OPTIONS.skipUnseen,
    rollback: input.rollback !== undefined ? !!input.rollback : DEFAULT_OPTIONS.rollback,
    inGameMenu: input.inGameMenu !== undefined ? !!input.inGameMenu : DEFAULT_OPTIONS.inGameMenu
  };
}

function generateRpy(options) {
  const opts = normalizeOptions(options);
  const pyBool = b => (b ? 'True' : 'False');
  return `# AGY Box Ren'Py Trainer Bridge (Auto-generated, safe to uninstall)
init 999 python:
    if ${pyBool(opts.developer)}:
        config.developer = True
    if ${pyBool(opts.console)}:
        config.console = True
    if ${pyBool(opts.skipUnseen)}:
        config.allow_skipping = True
        config.fast_skipping = True
        preferences.skip_unseen = True
    if ${pyBool(opts.rollback)}:
        config.rollback_enabled = True
        if config.hard_rollback_limit < 256:
            config.hard_rollback_limit = 256

    _agy_skip_names = set([
        "True", "False", "None", "main_menu", "save_name", "_version",
        "_game_menu_screen", "_rollback", "_skipping", "_dismiss_pause",
        "quick_menu", "mouse_visible", "suppress_overlay", "nvl_list",
        "menu", "adv", "nvl", "narrator", "extend"
    ])

    def _agy_list_vars(query="", kind="num"):
        q = (query or "").strip().lower()
        out = []
        for k, v in renpy.store.__dict__.items():
            if not k or k.startswith("_") or k in _agy_skip_names:
                continue
            if kind == "bool":
                if type(v) is bool:
                    if not q or q in k.lower():
                        out.append((k, v))
            else:
                if type(v) in (int, float) and type(v) is not bool:
                    if not q or q in k.lower():
                        out.append((k, v))
        out.sort(key=lambda x: x[0].lower())
        return out[:120]

    def _agy_add_var(name, delta):
        cur = getattr(renpy.store, name, 0)
        if type(cur) is float:
            setattr(renpy.store, name, cur + float(delta))
        else:
            setattr(renpy.store, name, int(cur) + int(delta))
        renpy.restart_interaction()

    def _agy_set_var(name, val):
        setattr(renpy.store, name, val)
        renpy.restart_interaction()

    def _agy_unlock_gallery():
        count = 0
        try:
            for k in list(persistent.__dict__.keys()):
                if k.startswith("_"):
                    continue
                v = getattr(persistent, k, None)
                kl = k.lower()
                if type(v) is bool and not v and any(w in kl for w in ("cg", "gallery", "unlock", "scene", "replay", "ending", "end_", "album")):
                    setattr(persistent, k, True)
                    count += 1
        except Exception:
            pass
        renpy.notify("AGY 魔盒：已尝试解锁 %d 个画廊/回想标记" % count)

    def _agy_toggle_menu():
        if renpy.get_screen("agy_trainer_menu"):
            renpy.hide_screen("agy_trainer_menu")
        else:
            renpy.show_screen("agy_trainer_menu")
        renpy.restart_interaction()

    if ${pyBool(opts.inGameMenu)}:
        config.underlay.append(renpy.Keymap(
            K_F8=_agy_toggle_menu,
            shift_K_g=_agy_toggle_menu
        ))

default _agy_query = ""
default _agy_tab = "num"

screen agy_trainer_menu():
    zorder 200
    modal True
    frame:
        xalign 0.5
        yalign 0.5
        xsize 900
        ysize 620
        padding (20, 20)
        background "#122422ee"
        vbox:
            spacing 10
            hbox:
                xfill True
                text "绅士魔盒 · Ren'Py 实时修改菜单 (F8 开关)" size 24 color "#ffda7b" bold True
                textbutton "关闭" xalign 1.0 action Hide("agy_trainer_menu")
            hbox:
                spacing 10
                textbutton "数值变量" action SetVariable("_agy_tab", "num")
                textbutton "布尔开关" action SetVariable("_agy_tab", "bool")
                textbutton "尝试解锁画廊标记" action Function(_agy_unlock_gallery)
                textbutton "打开控制台 (Shift+O)" action Function(renpy.show_screen, "_console")
            hbox:
                spacing 8
                text "筛选：" size 18 color "#dceee7" yalign 0.5
                input value VariableInputValue("_agy_query") length 32 color "#ffffff"
                textbutton "清空" action SetVariable("_agy_query", "")
            viewport:
                scrollbars "vertical"
                mousewheel True
                ysize 440
                vbox:
                    spacing 6
                    if _agy_tab == "num":
                        for k, v in _agy_list_vars(_agy_query, "num"):
                            hbox:
                                spacing 8
                                text "[k] = [v]" size 17 color "#f4faf7" xsize 430
                                textbutton "+10" action Function(_agy_add_var, k, 10)
                                textbutton "+100" action Function(_agy_add_var, k, 100)
                                textbutton "+1000" action Function(_agy_add_var, k, 1000)
                                textbutton "99999" action Function(_agy_set_var, k, 99999)
                    else:
                        for k, v in _agy_list_vars(_agy_query, "bool"):
                            hbox:
                                spacing 10
                                text "[k]" size 17 color "#f4faf7" xsize 560
                                textbutton ("ON" if v else "OFF") action Function(_agy_set_var, k, not v)
`;
}

function mount(root, options) {
  const info = detect(root);
  if (!info) throw new Error('未检测到有效的 Ren\'Py 游戏目录（需要包含 game 和 renpy 文件夹）。');
  const { rpy, rpyc } = modPaths(root);
  const content = generateRpy(options);
  const tmp = `${rpy}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, rpy);
  if (fs.existsSync(rpyc)) {
    try { fs.unlinkSync(rpyc); } catch {}
  }
  return { installed: true, filePath: rpy };
}

function unmount(root) {
  const { rpy, rpyc } = modPaths(root);
  if (fs.existsSync(rpy)) fs.unlinkSync(rpy);
  if (fs.existsSync(rpyc)) fs.unlinkSync(rpyc);
  return { installed: false };
}

function findSavesDir(root) {
  const localSaves = path.join(path.resolve(root), 'game', 'saves');
  if (fs.lstatSync(localSaves, { throwIfNoEntry: false })?.isDirectory()) return localSaves;
  if (process.env.APPDATA) {
    const appDataRenpy = path.join(process.env.APPDATA, 'RenPy');
    if (fs.lstatSync(appDataRenpy, { throwIfNoEntry: false })?.isDirectory()) return appDataRenpy;
  }
  return path.join(path.resolve(root), 'game');
}

module.exports = {
  DEFAULT_OPTIONS,
  detect,
  isInstalled,
  normalizeOptions,
  mount,
  unmount,
  findSavesDir
};
