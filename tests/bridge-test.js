const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
let poll;
let commands = [{ type:'settings', value:{ allAttack:true, oneHit:true, invincible:true, moveRate:2, locks:{3:17}, fastText:true, fastAnimation:true, shopStep99:true } }];
function Game_Player() {}
Game_Player.prototype.realMoveSpeed = () => 4;
Game_Player.prototype.canPass = () => false;
Game_Player.prototype.executeEncounter = () => true;
function Game_Action() {}
Game_Action.prototype.subject = () => ({ isActor:() => true });
Game_Action.prototype.isForOpponent = () => true;
Game_Action.prototype.isForAll = () => false;
Game_Action.prototype.isForOne = () => true;
Game_Action.prototype.isForRandom = () => false;
Game_Action.prototype.isDamage = () => true;
Game_Action.prototype.makeDamageValue = () => 10;
function Game_BattlerBase() { this.hp = 1; this.mhp = 100; }
Game_BattlerBase.prototype.isActor = () => true;
Game_BattlerBase.prototype.setHp = function (hp) { this.hp = hp; };
function Game_Variables() { this.values = {}; }
Game_Variables.prototype.setValue = function (id,value) { this.values[id] = value; };
Game_Variables.prototype.value = function (id) { return this.values[id] || 0; };
function Game_Party() {}
Game_Party.prototype.maxItems = () => 99;
Game_Party.prototype.maxGold = () => 99999999;
function Window_Message() { this.pause = false; this._textState = null; }
Window_Message.prototype.updateMessage = () => false;
Window_Message.prototype.updateInput = () => false;
Window_Message.prototype.terminateMessage = function () { this.terminated = true; };
function Window_ShopNumber() { this.amount = 0; }
Window_ShopNumber.prototype.changeNumber = function (amount) { this.amount += amount; };
function Sprite_Animation() { this.ticks = 0; }
Sprite_Animation.prototype.update = function () { this.ticks++; };
function XMLHttpRequest() { this.status = 200; }
XMLHttpRequest.prototype.open = function (method,url) { this.url = url; };
XMLHttpRequest.prototype.setRequestHeader = () => {};
XMLHttpRequest.prototype.send = function () {
  this.responseText = JSON.stringify(this.url.includes('/commands') ? {commands:commands.splice(0)} : {ok:true});
  this.onload();
};
const actor = new Game_BattlerBase();
Object.assign(actor,{mp:20,tp:10,mmp:50,level:1,actorId:()=>1,name:()=> '勇者',currentExp:()=>0,param:()=>10});
const context = {
  PluginManager:{parameters:()=>({gameId:'test',port:'18473'})},
  Game_Player,Game_Action,Game_BattlerBase,Game_Variables,Game_Party,Window_Message,Window_ShopNumber,Sprite_Animation,
  BattleManager:{makeRewards(){this._rewards={exp:10,gold:20};}},
  XMLHttpRequest,Input:{isPressed:()=>true},
  setInterval(fn){poll=fn;},console,Math,Date,
  $gameParty:{members:()=>[actor],gold:()=>0,numItems:()=>0},
  $gameVariables:new Game_Variables(),$gameSwitches:{value:()=>false},
  $dataSystem:{gameTitle:'测试',variables:['','','','锁定值'],switches:['']},
  $dataItems:[],$dataWeapons:[],$dataArmors:[],$dataMapInfos:[],
  $gameMap:{mapId:()=>1}
};
vm.runInNewContext(fs.readFileSync(require('node:path').join(__dirname,'../bridge/AGY_TrainerBridge.js'),'utf8'),context);
poll(); poll();
assert.equal(new Game_Player().realMoveSpeed(),5);
assert.equal(new Game_Action().isForOne(),false);
assert.equal(new Game_Action().isForAll(),true);
assert.equal(new Game_Action().makeDamageValue({isEnemy:()=>true,hp:50},false),999999);
assert.equal(new Game_Party().maxItems(),9999);
assert.equal(new Game_Party().maxGold(),9999999999);
context.$gameVariables.setValue(3,42); assert.equal(context.$gameVariables.value(3),17);
actor.setHp(1); assert.equal(actor.hp,100);
const shop=new Window_ShopNumber();shop.changeNumber(1);assert.equal(shop.amount,99);
const animation=new Sprite_Animation();animation.update();assert.equal(animation.ticks,3);
console.log('PASS: bridge runtime hooks, settings, all-target attack, one-hit, HP and variable locks, item cap, shop and animation speed');
