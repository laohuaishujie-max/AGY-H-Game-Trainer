/*:
 * @target MV MZ
 * @plugindesc 本机 RPG Maker 实时修改器桥接
 * @author AGY
 * @param gameId
 * @type string
 * @param port
 * @type string
 * @default 18473
 */
(function () {
  'use strict';
  var params = PluginManager.parameters('AGY_TrainerBridge');
  var gameId = String(params.gameId || '');
  var port = Number(params.port || 18473);
  if (!gameId || !port) return;
  var base = 'http://127.0.0.1:' + port;
  var session = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
  var ready = false;
  var busy = false;
  var lastSnapshot = 0;
  var licensedSettingsReceived = false;
  var settings = {
    allAttack: false, oneHit: false, invincible: false, noclip: false,
    noEncounter: false, fastText: false, fastAnimation: false, shopStep99: false,
    autoTranslate: true, freezeTime: false,
    moveRate: 1, expRate: 1, goldRate: 1, locks: {}
  };
  var chronusHooked = false;
  var frozenChronusMeter = null;
  function isTimeFrozen() {
    if (settings.freezeTime) return true;
    var locks = settings.locks || {};
    var tvars = findBridgeTimeVars();
    for (var i = 0; i < tvars.length; i++) {
      if (locks[tvars[i]] !== undefined) return true;
    }
    return false;
  }
  function installChronusHook() {
    if (chronusHooked || typeof Game_Chronus === 'undefined' || !Game_Chronus.prototype) return;
    chronusHooked = true;
    if (typeof Game_Chronus.prototype.addTime === 'function') {
      var origAddTime = Game_Chronus.prototype.addTime;
      Game_Chronus.prototype.addTime = function (value) {
        if (isTimeFrozen()) return;
        return origAddTime.apply(this, arguments);
      };
    }
    if (typeof Game_Chronus.prototype.update === 'function') {
      var origChronusUpdate = Game_Chronus.prototype.update;
      Game_Chronus.prototype.update = function () {
        if (isTimeFrozen()) {
          if (frozenChronusMeter === null) frozenChronusMeter = this._timeMeter;
          var ret = origChronusUpdate.apply(this, arguments);
          this._timeMeter = frozenChronusMeter;
          return ret;
        }
        frozenChronusMeter = null;
        return origChronusUpdate.apply(this, arguments);
      };
    }
  }
  var transMap = Object.create(null);
  var transCount = 0;
  var transFetched = false;
  var transBusy = false;

  function loadTranslation(force) {
    if (!ready || transBusy || (!force && transFetched)) return;
    transBusy = true;
    request('GET', '/api/bridge/translation?gameId=' + encodeURIComponent(gameId) + '&session=' + encodeURIComponent(session), null, function (ok, res) {
      transBusy = false;
      if (!ok || !res) return;
      transFetched = true;
      transMap = Object.create(null);
      transCount = 0;
      if (res.found && res.map && typeof res.map === 'object') {
        var keys = Object.keys(res.map);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i], v = res.map[k];
          if (typeof v === 'string' && v.length) { transMap[k] = v; transCount++; }
        }
      }
    });
  }

  function translateText(text) {
    if (!settings.autoTranslate || !transCount || typeof text !== 'string' || !text.length) return text;
    if (Object.prototype.hasOwnProperty.call(transMap, text)) return transMap[text];
    var trimmed = text.trim();
    if (trimmed && trimmed !== text && Object.prototype.hasOwnProperty.call(transMap, trimmed)) {
      return text.replace(trimmed, transMap[trimmed]);
    }
    if (text.indexOf('\n') >= 0) {
      var lines = text.split('\n');
      var changed = false;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i];
        if (Object.prototype.hasOwnProperty.call(transMap, line)) { lines[i] = transMap[line]; changed = true; }
        else {
          var lt = line.trim();
          if (lt && Object.prototype.hasOwnProperty.call(transMap, lt)) { lines[i] = line.replace(lt, transMap[lt]); changed = true; }
        }
      }
      if (changed) return lines.join('\n');
    }
    return text;
  }

  function request(method, route, data, done) {
    var xhr = new XMLHttpRequest();
    xhr.open(method, base + route, true);
    xhr.timeout = 2500;
    if (data) xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.onload = function () {
      var result = null;
      try { result = JSON.parse(xhr.responseText); } catch (e) {}
      done(xhr.status >= 200 && xhr.status < 300, result);
    };
    xhr.onerror = xhr.ontimeout = function () { done(false, null); };
    try { xhr.send(data ? JSON.stringify(data) : null); } catch (e) { done(false, null); }
  }
  function finite(value, fallback) {
    var n = Number(value);
    return isFinite(n) ? n : fallback;
  }
  function integer(value, fallback) { return Math.trunc(finite(value, fallback)); }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function primitive(value) {
    if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
    return value == null ? 0 : '[对象]';
  }
  function catalog(data) {
    var out = [];
    if (!data) return out;
    for (var i = 1; i < data.length; i++) {
      if (data[i]) out.push({ id: i, name: data[i].name || ('#' + i) });
    }
    return out;
  }
  function snapshot() {
    if (!$gameParty || !$gameVariables || !$gameSwitches || !$dataSystem) return null;
    var actors = $gameParty.members().map(function (a) {
      return {
        id: a.actorId(), name: a.name(), level: a.level, hp: a.hp, mp: a.mp, tp: a.tp,
        maxHp: a.mhp, maxMp: a.mmp, exp: a.currentExp(),
        params: [0,1,2,3,4,5,6,7].map(function (i) { return a.param(i); })
      };
    });
    var variables = [];
    var switches = [];
    var i;
    for (i = 1; i < ($dataSystem.variables || []).length; i++) {
      variables.push({ id: i, name: $dataSystem.variables[i] || ('#' + i), value: primitive($gameVariables.value(i)) });
    }
    for (i = 1; i < ($dataSystem.switches || []).length; i++) {
      switches.push({ id: i, name: $dataSystem.switches[i] || ('#' + i), value: !!$gameSwitches.value(i) });
    }
    var inventory = { item: {}, weapon: {}, armor: {} };
    [['item', $dataItems], ['weapon', $dataWeapons], ['armor', $dataArmors]].forEach(function (pair) {
      if (!pair[1]) return;
      for (var j = 1; j < pair[1].length; j++) if (pair[1][j]) inventory[pair[0]][j] = $gameParty.numItems(pair[1][j]);
    });
    return {
      title: $dataSystem.gameTitle || '', gold: $gameParty.gold(), actors: actors,
      items: catalog($dataItems), weapons: catalog($dataWeapons), armors: catalog($dataArmors),
      inventory: inventory, variables: variables, switches: switches,
      maps: ($dataMapInfos || []).reduce(function (all, map, index) {
        if (map) all.push({ id: index, name: map.name || ('#' + index) });
        return all;
      }, []),
      mapId: $gameMap ? $gameMap.mapId() : 0
    };
  }
  function actorById(id) { return $gameActors && $gameActors.actor(integer(id, 0)); }
  function applySettings(value) {
    if (!value || typeof value !== 'object') return;
    licensedSettingsReceived = true;
    Object.keys(settings).forEach(function (key) { if (Object.prototype.hasOwnProperty.call(value, key)) settings[key] = value[key]; });
    installChronusHook();
    if (!isTimeFrozen()) frozenChronusMeter = null;
    else if (typeof $gameSystem !== 'undefined' && $gameSystem && typeof $gameSystem.chronus === 'function') {
      try {
        var ch = $gameSystem.chronus();
        if (ch && frozenChronusMeter === null) frozenChronusMeter = ch._timeMeter;
      } catch (e) {}
    }
    var locks = settings.locks || {};
    Object.keys(locks).forEach(function (id) {
      if ($gameVariables && isFinite(Number(locks[id]))) $gameVariables.setValue(Number(id), Number(locks[id]));
    });
    if (settings.invincible && $gameParty) $gameParty.members().forEach(function (a) { a.setHp(a.mhp); });
  }
  function execute(command) {
    if (!command || !$gameParty) return;
    var id = integer(command.id, 0);
    var value = finite(command.value, 0);
    var actor, data, kind, amount;
    switch (command.type) {
      case 'settings': applySettings(command.value); if (settings.autoTranslate) loadTranslation(false); break;
      case 'reloadTranslation': loadTranslation(true); break;
      case 'gold': $gameParty.gainGold(integer(value, 0) - $gameParty.gold()); break;
      case 'heal': $gameParty.members().forEach(function (a) { a.setHp(a.mhp); a.setMp(a.mmp); a.setTp(100); }); break;
      case 'actor':
        actor = actorById(id);
        if (!actor || !$gameParty.members().includes(actor)) break;
        if (command.field === 'level') actor.changeLevel(clamp(integer(value, 1), 1, actor.maxLevel()), false);
        else if (command.field === 'exp') actor.changeExp(Math.max(0, integer(value, 0)), false);
        else if (command.field === 'hp') actor.setHp(clamp(integer(value, 0), 0, actor.mhp));
        else if (command.field === 'mp') actor.setMp(clamp(integer(value, 0), 0, actor.mmp));
        else if (command.field === 'tp') actor.setTp(clamp(integer(value, 0), 0, 100));
        else if (/^param[0-7]$/.test(command.field)) {
          var paramId = Number(command.field.slice(5));
          actor.addParam(paramId, integer(value, 0) - actor.param(paramId));
        }
        break;
      case 'item':
        kind = command.kind;
        data = kind === 'item' ? $dataItems : kind === 'weapon' ? $dataWeapons : kind === 'armor' ? $dataArmors : null;
        if (!data || !data[id]) break;
        amount = integer(command.amount, 0);
        if (command.mode === 'set') amount -= $gameParty.numItems(data[id]);
        $gameParty.gainItem(data[id], amount);
        break;
      case 'variable': if (id > 0 && $dataSystem.variables[id] !== undefined) $gameVariables.setValue(id, value); break;
      case 'switch': if (id > 0 && $dataSystem.switches[id] !== undefined) $gameSwitches.setValue(id, !!command.value); break;
      case 'switchAll':
        for (var i = 1; i < $dataSystem.switches.length; i++) $gameSwitches.setValue(i, !!command.value);
        break;
      case 'transfer':
        if ($gamePlayer && typeof $gamePlayer.reserveTransfer === 'function' && Number(command.mapId) > 0) {
          var tx = isFinite(Number(command.x)) ? Math.max(0, Math.floor(Number(command.x))) : 1;
          var ty = isFinite(Number(command.y)) ? Math.max(0, Math.floor(Number(command.y))) : 1;
          if ($gameMap && $gameMap._interpreter && $gameMap._interpreter.clear) $gameMap._interpreter.clear();
          if ($gameTemp && $gameTemp.clearDestination) $gameTemp.clearDestination();
          if ($gameMessage && $gameMessage.clear) $gameMessage.clear();
          $gamePlayer.reserveTransfer(Math.floor(Number(command.mapId)), tx, ty, 0, 0);
          if (typeof SceneManager !== 'undefined' && typeof Scene_Map !== 'undefined' && !(SceneManager._scene instanceof Scene_Map)) {
            SceneManager.goto(Scene_Map);
          }
        }
        break;
    }
  }
  function poll() {
    if (busy || !$gameParty || !$dataSystem) return;
    busy = true;
    if (!ready) {
      request('POST', '/api/bridge/hello', { gameId: gameId, session: session }, function (ok) {
        ready = ok; busy = false;
        if (ok && settings.autoTranslate) loadTranslation(false);
      });
      return;
    }
    request('GET', '/api/bridge/commands?gameId=' + encodeURIComponent(gameId) + '&session=' + encodeURIComponent(session), null, function (ok, result) {
      busy = false;
      if (!ok) { ready = false; return; }
      (result.commands || []).forEach(function (command) { try { execute(command); } catch (e) { console.warn('AGY bridge command:', e); } });
      if (Date.now() - lastSnapshot >= 900) {
        var state = snapshot();
        if (state) {
          lastSnapshot = Date.now();
          request('POST', '/api/bridge/snapshot', { gameId: gameId, session: session, state: state }, function (sent) { if (!sent) ready = false; });
        }
      }
    });
  }
  setInterval(poll, 300);

  var originalMoveSpeed = Game_Player.prototype.realMoveSpeed;
  Game_Player.prototype.realMoveSpeed = function () {
    return originalMoveSpeed.call(this) + Math.log(Math.max(0.1, finite(settings.moveRate, 1))) / Math.LN2;
  };
  var originalCanPass = Game_Player.prototype.canPass;
  Game_Player.prototype.canPass = function (x, y, d) {
    return settings.noclip || originalCanPass.call(this, x, y, d);
  };
  var originalEncounter = Game_Player.prototype.executeEncounter;
  Game_Player.prototype.executeEncounter = function () {
    return settings.noEncounter ? false : originalEncounter.call(this);
  };
  var originalRewards = BattleManager.makeRewards;
  BattleManager.makeRewards = function () {
    originalRewards.call(this);
    if (this._rewards) {
      this._rewards.exp = Math.floor(this._rewards.exp * finite(settings.expRate, 1));
      this._rewards.gold = Math.floor(this._rewards.gold * finite(settings.goldRate, 1));
    }
  };
  var originalForAll = Game_Action.prototype.isForAll;
  function allEnemies(action) { return !!settings.allAttack && action.subject() && action.subject().isActor() && action.isForOpponent(); }
  Game_Action.prototype.isForAll = function () {
    return allEnemies(this) || originalForAll.call(this);
  };
  var originalForOne = Game_Action.prototype.isForOne;
  Game_Action.prototype.isForOne = function () { return allEnemies(this) ? false : originalForOne.call(this); };
  var originalForRandom = Game_Action.prototype.isForRandom;
  Game_Action.prototype.isForRandom = function () { return allEnemies(this) ? false : originalForRandom.call(this); };
  var originalDamage = Game_Action.prototype.makeDamageValue;
  Game_Action.prototype.makeDamageValue = function (target, critical) {
    if (settings.oneHit && this.subject() && this.subject().isActor() && target.isEnemy() && this.isDamage()) return Math.max(999999, target.hp);
    return originalDamage.call(this, target, critical);
  };
  var originalSetHp = Game_BattlerBase.prototype.setHp;
  Game_BattlerBase.prototype.setHp = function (hp) {
    return originalSetHp.call(this, settings.invincible && this.isActor() ? this.mhp : hp);
  };
  var originalSetVariable = Game_Variables.prototype.setValue;
  Game_Variables.prototype.setValue = function (id, value) {
    var locked = settings.locks && settings.locks[id];
    return originalSetVariable.call(this, id, locked === undefined ? value : Number(locked));
  };
  var originalMaxItems = Game_Party.prototype.maxItems;
  Game_Party.prototype.maxItems = function (item) { var limit=originalMaxItems.call(this,item); return licensedSettingsReceived ? Math.max(9999,limit) : limit; };
  var originalMaxGold = Game_Party.prototype.maxGold;
  Game_Party.prototype.maxGold = function () { var limit=originalMaxGold.call(this); return licensedSettingsReceived ? Math.max(9999999999,limit) : limit; };
  var originalMessageUpdate = Window_Message.prototype.updateMessage;
  Window_Message.prototype.updateMessage = function () {
    if (settings.fastText) { this._showFast = true; this._lineShowFast = true; }
    return originalMessageUpdate.call(this);
  };
  var originalMessageInput = Window_Message.prototype.updateInput;
  Window_Message.prototype.updateInput = function () {
    if (settings.fastText && this.pause && Input.isPressed('ok')) {
      this.pause = false;
      if (!this._textState) { this.terminateMessage(); return true; }
    }
    return originalMessageInput.call(this);
  };
  var originalShopChange = Window_ShopNumber.prototype.changeNumber;
  Window_ShopNumber.prototype.changeNumber = function (amount) {
    return originalShopChange.call(this, settings.shopStep99 ? Math.sign(amount) * 99 : amount);
  };
  function accelerate(klass) {
    if (!klass || !klass.prototype || !klass.prototype.update) return;
    var old = klass.prototype.update;
    klass.prototype.update = function () {
      old.call(this);
      if (settings.fastAnimation) { old.call(this); old.call(this); }
    };
  }
  accelerate(typeof Sprite_Animation !== 'undefined' ? Sprite_Animation : null);
  accelerate(typeof Sprite_AnimationMV !== 'undefined' ? Sprite_AnimationMV : null);

  if (typeof Game_Message !== 'undefined' && Game_Message.prototype) {
    if (Game_Message.prototype.add) {
      var origMsgAdd = Game_Message.prototype.add;
      Game_Message.prototype.add = function (text) {
        return origMsgAdd.call(this, translateText(text));
      };
    }
    if (Game_Message.prototype.setChoices) {
      var origSetChoices = Game_Message.prototype.setChoices;
      Game_Message.prototype.setChoices = function (choices, defaultType, cancelType) {
        var mapped = Array.isArray(choices) ? choices.map(translateText) : choices;
        return origSetChoices.call(this, mapped, defaultType, cancelType);
      };
    }
    if (Game_Message.prototype.setSpeakerName) {
      var origSpeaker = Game_Message.prototype.setSpeakerName;
      Game_Message.prototype.setSpeakerName = function (speakerName) {
        return origSpeaker.call(this, translateText(speakerName));
      };
    }
  }
  if (typeof Window_Base !== 'undefined' && Window_Base.prototype) {
    if (Window_Base.prototype.drawText) {
      var origDrawText = Window_Base.prototype.drawText;
      Window_Base.prototype.drawText = function (text, x, y, maxWidth, align) {
        return origDrawText.call(this, translateText(text), x, y, maxWidth, align);
      };
    }
    if (Window_Base.prototype.drawTextEx) {
      var origDrawTextEx = Window_Base.prototype.drawTextEx;
      Window_Base.prototype.drawTextEx = function (text, x, y, width) {
        return origDrawTextEx.call(this, translateText(text), x, y, width);
      };
    }
  }
  if (typeof Bitmap !== 'undefined' && Bitmap.prototype && Bitmap.prototype.drawText) {
    var origBmpDrawText = Bitmap.prototype.drawText;
    Bitmap.prototype.drawText = function (text, x, y, maxWidth, lineHeight, align) {
      return origBmpDrawText.call(this, translateText(text), x, y, maxWidth, lineHeight, align);
    };
  }

  // In-game quick hotkeys (F1: Invincible, F2: One-Hit, F3: Full Heal, F4: Freeze Time)
  var agyToastEl = null, agyToastTimer = null;
  function showAgyToast(msg) {
    try {
      if (typeof document === 'undefined' || !document.body) return;
      if (!agyToastEl) {
        agyToastEl = document.createElement('div');
        agyToastEl.style.cssText = 'position:fixed;top:14px;left:14px;z-index:99999;background:rgba(18,52,48,0.92);color:#ffda7b;border:1px solid rgba(255,218,123,0.65);border-radius:10px;padding:7px 14px;font:600 14px "Microsoft YaHei",sans-serif;pointer-events:none;transition:opacity .25s';
        document.body.appendChild(agyToastEl);
      }
      agyToastEl.textContent = 'AGY Box · ' + msg;
      agyToastEl.style.opacity = '1';
      clearTimeout(agyToastTimer);
      agyToastTimer = setTimeout(function () { if (agyToastEl) agyToastEl.style.opacity = '0'; }, 1600);
    } catch (e) {}
  }
  function findBridgeTimeVars() {
    var out = [], exact = [];
    if (!$dataSystem || !Array.isArray($dataSystem.variables) || !$gameVariables) return out;
    var excludeRe = /文字列|消費|経過|制限|待ち|消える|監視|保存|余韻|プレイ|play\s*time|総|累計|total|会話|イベント|イベ|終了|入浴|宝探し|釣り|射的|輪投げ|配膳|問題|next|次|曜日/i;
    var exactRe = /現在の?.{0,6}(時間帯|時刻|時間[：:\s]*[時分]|時\b|分\b)|^(current[_\s]*)?(time|hour|minute|period)\b/i;
    for (var i = 1; i < $dataSystem.variables.length; i++) {
      var name = $dataSystem.variables[i] || '';
      if (!name || excludeRe.test(name)) continue;
      var val = $gameVariables.value(i);
      if (typeof val !== 'number' || !isFinite(val)) continue;
      if (exactRe.test(name)) exact.push(i);
      else if (/時間帯|時刻|時計|hour|minute|clock|\btime\b/i.test(name)) out.push(i);
    }
    return exact.length ? exact : out;
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('keydown', function (ev) {
      if (!ready || !$gameParty || !$dataSystem) return;
      var k = ev.key;
      if (k === 'F1') {
        settings.invincible = !settings.invincible;
        showAgyToast('无敌已' + (settings.invincible ? '开启' : '关闭') + ' (F1)');
      } else if (k === 'F2') {
        settings.oneHit = !settings.oneHit;
        showAgyToast('一击必杀已' + (settings.oneHit ? '开启' : '关闭') + ' (F2)');
      } else if (k === 'F3') {
        $gameParty.members().forEach(function (a) { a.setHp(a.mhp); a.setMp(a.mmp); if (a.recoverAll) a.recoverAll(); });
        showAgyToast('全队已满血满蓝 (F3)');
      } else if (k === 'F4') {
        installChronusHook();
        var tvars = findBridgeTimeVars();
        var hasChronus = (typeof Game_Chronus !== 'undefined');
        if (!tvars.length && !hasChronus) { showAgyToast('未自动匹配到时间变量 (F4)'); return; }
        settings.locks = settings.locks || {};
        var anyLocked = !!settings.freezeTime || tvars.some(function (id) { return settings.locks[id] !== undefined; });
        if (anyLocked) {
          settings.freezeTime = false;
          frozenChronusMeter = null;
          tvars.forEach(function (id) { delete settings.locks[id]; });
          showAgyToast('已解除时间锁定 (F4)');
        } else {
          settings.freezeTime = true;
          if (typeof $gameSystem !== 'undefined' && $gameSystem && typeof $gameSystem.chronus === 'function') {
            try { var ch = $gameSystem.chronus(); if (ch) frozenChronusMeter = ch._timeMeter; } catch (e) {}
          }
          tvars.forEach(function (id) { settings.locks[id] = Number($gameVariables.value(id)) || 0; });
          showAgyToast('已锁定当前时间 (F4)');
        }
      }
    });
  }
})();
