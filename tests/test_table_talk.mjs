import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../web/v32.js";
import "../web/banter.js";
import "../web/table-talk.js";
import "../web/engine.js";

assert.equal(TioTalk.ready, false);
assert.equal(TioTalk.options(true).n_gpu_layers, 0);
assert.equal(TioTalk.options(false).n_gpu_layers, undefined);
assert.equal(TioTalk.options(true).n_parallel, 1);
const sample = {createChatCompletion: async ({max_tokens}) => {
  assert.equal(max_tokens, 4);
  return {choices:[{message:{content:"Hello"}}]};
}};
const probe = new AbortController();
assert.equal((await TioTalk.complete(sample, [], probe.signal, 4)).message.content, "Hello");
await assert.rejects(TioTalk.complete({createChatCompletion:async () => ({})}, [], probe.signal, 4), /no message/);
probe.abort();
await assert.rejects(TioTalk.complete(sample, [], probe.signal, 4), {name:"AbortError"});
assert.equal(TioTalk.diagnostic(new TypeError("no GPU")), "TypeError · no GPU");
TioLocal.setLoader(async (path, binary) => {
  const b = readFileSync(new URL("../web/" + path, import.meta.url));
  return binary ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : JSON.parse(b);
});
const api = TioLocal.api;
const create = banter => api("POST","games",{opponents:["tio","v32","farmor"], human_names:["Alex"],
  seed:12, human_seat:"first", banter});
const st = await create("normal");
const path = "games/" + st.id;
const ask = (await api("POST",path+"/chat",{seat:0,comment:"Siv, what am I saving for?"})).chat;
assert.equal(TioTalk.cleanReply("I'm just a game, Siv.", []), null);
assert.equal(TioTalk.cleanReply("Siv: Pass the dice! 🎲", []), "Pass the dice! 🎲");
assert.equal(TioTalk.cleanReply("I'll take my eggs and count them slowly! 🐔",
  [{}, {content:"Farmor: I'll take my eggs and count them slowly."}]), null);
const chat = [
  {seat:0,comment:"I'm saving for a boat."}, {seat:2,comment:"Nice!"},
  {seat:0,comment:"Actually, a piano instead."}, {seat:2,comment:"Bravo!"},
  {seat:3,comment:"I'm saving for a car."},
];
assert.equal(TioTalk.choose(st,ask,chat).seat,2);
const prompts = TioTalk.prompt(st,2,ask,chat);
assert.deepEqual(prompts.slice(1).map(m=>m.content),["Alex: Actually, a piano instead.","Bravo!","Alex: "+ask.comment]);
assert.equal(prompts[2].role,"assistant");
assert.equal(TioTalk.history(chat,st.players,2,{...ask,comment:"What is Farmor saving for?"}).at(-1).seat,3);
assert.equal(TioTalk.history([...chat,...chat,...chat],st.players,2,ask).length<=4,true);
const reply = {seat:2,turn:1,comment:"A piano! 🎹"};
assert.equal((await api("POST",path+"/chat-reply",reply)).chat.generated,true);
assert.deepEqual(await api("POST",path+"/chat-reply",reply),{});
assert.deepEqual(await api("POST",path+"/chat-reply",{...reply,seat:0,comment:"Oops"}),{});
const after = await api("GET",path);
assert.equal(after.chat.at(-1).comment,reply.comment);
assert.deepEqual(after.dice,st.dice);
assert.equal(after.seq,st.seq);
assert.equal(TioTalk.choose(st,{seat:null,comment:"Hello"},after.chat).seat,3);
assert.equal(TioTalk.choose(st,{seat:0,comment:"What did I say again?"},after.chat).seat,2);
assert.equal(TioTalk.choose(st,{seat:0,comment:"Tio, what do you think?"},after.chat).seat,1);
assert.equal(TioTalk.automatic(st, [], null, true).bot.seat, 1);
assert.equal(TioTalk.automatic(after, [], null, true), undefined);
assert.equal(TioTalk.automatic({...st, terminal:true}, [], null, true), undefined);
const bank = {type:"bank", player:0, turn:1};
assert.equal(TioTalk.automatic(st, [bank]).bot.seat, 1);
const remark = {seat:1, comment:"Farmor, are you ready?", turn:1};
assert.equal(TioTalk.automatic({...st, chat:[remark]}, [], remark).bot.seat, 3);
assert.equal(TioTalk.automatic(st, [], {...remark, generated:true}), undefined);
assert.equal(TioTalk.cleanReply("First to 100 points!", []), null);
const lively = {...st,config:{banter:"lively"}};
const plan = TioTalk.automatic(lively,[{type:"bank",turn:1,player:3}]);
assert.equal(plan.bot.name,"Farmor");
assert(plan.messages.at(-1).content.includes("You just banked"));
assert(plan.followUp);
const replyPlan = TioTalk.reaction(lively,{seat:3,turn:1,comment:"Siv, your move!"});
assert.equal(replyPlan.bot.name,"Siv");
assert(!replyPlan.followUp);
assert(!TioTalk.automatic({...lively, chat:[{turn:1,generated:true}]}, [{...bank,turn:2}]));
assert.equal(TioTalk.automatic(lively,[{type:"bust",turn:1,player:1}]).bot.name,"Tio");
assert.equal(TioTalk.automatic(lively,[{type:"keep",hot_dice:true,player:2}]).bot.name,"Siv");
const off = await create("off");
assert.deepEqual(await api("POST","games/"+off.id+"/chat-reply",reply),{});
const signal = TioTalk.begin();
TioTalk.cancel();
assert(signal.aborted);
console.log("Table Talk selection, history, persistence and isolation passed");
