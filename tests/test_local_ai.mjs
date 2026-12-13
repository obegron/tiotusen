// Run without llama.cpp or network access using node tests/test_local_ai.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const requests = [], saved = new Map();
let invalid = false, offline = false, limited = false;
async function mockFetch(url, options) {
  const body = options.body && JSON.parse(options.body);
  requests.push({ url, options, body });
  if (limited) return new Response(null, {status: 429});
  if (offline) throw new TypeError("Offline");
  if (url.endsWith("/models")) return Response.json({ data: [{ id: "default" }, { id: "second" }] });
  const props = body.response_format.json_schema.schema.properties;
  const answer = {};
  if (props.move) answer.move = invalid ? 999 : props.move.maximum; // best bank if available
  if (props.comment) answer.comment = props.move ? `Remark #${requests.length}!` : body.messages[0].content.startsWith("GAME OVER") ? "Well played!" : "Ouch!";
  return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] });
}
function load() {
  const context = vm.createContext({ URL, AbortController, setTimeout, clearTimeout, fetch: mockFetch,
    localStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v) } });
  for (const file of ["local-ai", "engine"]) {
    vm.runInContext(readFileSync(new URL("../web/" + file + ".js", import.meta.url), "utf8"), context);
  }
  return context;
}
const { TioAI: ai, TioLocal: { api } } = load();
const roster = async () => (await api("GET", "personas")).personas;
assert(!(await roster()).some(p => p.kind === "llm"));
const table = { seed: 777, human_names: [], opponents: ["ada", "greta", "bosse", "custom-ai", "ada", "greta"] };
await assert.rejects(api("POST", "games", table));
for (const url of ["https://example.org/v1", "http://127.0.0.1.evil.org", "http://localhost:9000/private",
  "file:///v1", "http://user:token@localhost/v1", "http://localhost/?key=secret", "http://192.168.1.1"]) {
  assert.throws(() => ai.endpoint(url));
}
assert.equal(ai.endpoint("http://[::1]:8000/"), "http://[::1]:8000/v1");
assert.equal(requests.length, 0);
const config = { ...ai.defaults, enabled: true, bust: true, name: "Didi", voice: "Dry humor",
  models: { greta: "second" }, defaultModel: "default" };
assert.equal((await ai.test(config)).length, 2);
assert.equal(requests.length, 3);
assert.equal(ai.personas().length, 0);
ai.configure(config);
assert.equal((await roster()).filter(p => p.kind === "llm").length, 4);
let st = await api("POST", "games", table);
assert.equal(st.players[3].name, "Didi");
assert.equal(st.players[4].name, "Ada 2");
const path = "games/" + st.id;
let busts = 0, turns = 0, silent = 0;
const gameStart = requests.length, spoken = new Set();
const actors = new Set();
while (!st.terminal && turns++ < 2500) {
  const { step, events, state } = await api("POST", path + "/bot-step");
  assert.equal(step.agent_error, undefined);
  if (spoken.has(st.turns_completed)) {
    assert.equal(step.chat, undefined);
    silent++;
  } else {
    assert.equal(step.chat.seat, st.active_player);
    spoken.add(st.turns_completed);
  }
  actors.add(step.seat);
  for (const e of events.filter(e => e.type === "bust")) {
    assert.equal(e.chat.comment, "Ouch!");
    assert.equal(e.chat.seat, e.player);
    busts++;
  }
  st = state;
}
assert(st.terminal && !st.truncated);
assert.equal(actors.size, 6);
assert(busts > 0 && silent > 0);
assert.equal(requests.length - gameStart, turns + busts + st.winners.length);
assert.equal(st.last_words.length, st.winners.length);
assert(st.last_words.every(m => m.winner && st.winners.includes(m.seat) && m.turn === st.turns_completed));
assert.equal(st.last_words[0].comment, "Well played!");
assert.equal(requests.at(-1).body.response_format.json_schema.schema.properties.move, undefined);
const contexts = requests.slice(gameStart).map(r => r.body.messages[1].content)
  .filter(p => p.includes("Recent banter")).map(p => p.split("\n"));
const rows = (lines, label) => JSON.parse(lines.find(l => l.startsWith(label)).split(": ").slice(1).join(": "));
assert.equal(Math.max(...contexts.map(lines => rows(lines, "Recent banter").length)), 10);
assert.equal(Math.max(...contexts.map(lines => rows(lines, "Actual results").length)), 6);
assert(contexts.some(lines => lines.join(" ").includes("passed you")));
assert(contexts.some(lines => lines.join(" ").includes("Their turn ended in a bust")));
for (const lines of contexts) {
  const turn = Number(lines[0].match(/on turn (\d+)/)[1]);
  assert(rows(lines, "Actual results").every(row => row[0] <= turn));
}
const chat = (await api("GET", path)).chat;
assert.equal(chat.at(-1).winner, true);
assert(chat.length > 10 && chat.length <= 400);
const resumed = load();
resumed.TioAI.configure(config);
const before = requests.length;
assert.equal(JSON.stringify((await resumed.TioLocal.api("GET", path)).chat), JSON.stringify(chat));
assert.equal(requests.length, before);
for (const { url, options } of requests) {
  assert(url.startsWith(config.url + "/"));
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
}
const prompts = requests.filter(r => r.body).map(r => r.body.messages[1].content);
for (const phrase of ["ON THE BOARD", "Before entry", "FINAL ROUND", "Recent banter", "Dry humor"]) {
  assert(prompts.some(p => p.includes(phrase)), phrase);
}
assert(requests.some(r => r.body?.model === "second" && r.body.messages[1].content.includes("Greta")));
await assert.rejects(api("POST", path + "/chat", { seat: null, comment: "Too late" }));
for (const [names, seat, label] of [[[], null, "Spectator"], [["Kai", "Pat"], 3, "Pat"]]) {
  const start = await api("POST", "games", { ...table, human_names: names, opponents: ["ada", "ada"], human_seat: "last" });
  const game = "games/" + start.id;
  assert(start.can_chat);
  const oldCount = requests.length;
  for (const bad of [{ seat: 0, comment: "No" }, { seat, comment: " " }, { seat, comment: "a".repeat(161) }]) {
    await assert.rejects(api("POST", game + "/chat", bad));
  }
  const { chat: msg } = await api("POST", game + "/chat", { seat, comment: "  Nice try!  " });
  assert.equal(msg.comment, "Nice try!");
  assert.equal(requests.length, oldCount);
  assert.equal(JSON.stringify(await api("GET", game)), JSON.stringify({ ...start, chat: [msg] }));
  assert((await api("POST", game + "/bot-step")).step.chat);
  const prompt = requests[oldCount].body.messages[1].content;
  assert(prompt.includes(JSON.stringify([1, label, "human", "Nice try!"])));
  assert(prompt.includes("latest human remark"));
}
// A human ends the game. The winner can be a different seat or several seats.
async function finish(scores, talk = true) {
  const start = await api("POST", "games", { seed: 7, human_names: ["Sam"], human_seat: "last", opponents: ["ada", "farmor"] });
  const key = "tiotusen.local.sessions", data = JSON.parse(saved.get(key));
  Object.assign(data[start.id].game, { scores, entered: [true, true, true], trigger_player: 0,
    final_turns_remaining: 1, active_player: 2, turns_completed: 32, has_bonus: false,
    dice: [1,2,2,3,3,4], saved: Array(6).fill(false), pot: 0 });
  saved.set(key, JSON.stringify(data));
  const game = load();
  game.TioAI.configure({ ...config, talk });
  const route = "games/" + start.id;
  const call = game.TioLocal.api;
  const { state } = await call("POST", route + "/action", { action: "bank", indices: [0] });
  assert(state.terminal);
  return { state, post: seat => call("POST", route + "/last-word", { seat, comment: "Good game!" }),
    reload: () => call("GET", route) };
}
const shared = await finish([10100, 9000, 10000]);
assert(requests.at(-1).body.messages[0].content.includes("shared first"));
assert.equal(shared.state.last_words[0].seat, 0);
await assert.rejects(shared.post(0));
await assert.rejects(shared.post(1));
const sharedReply = (await shared.post(2)).reply;
assert.equal(sharedReply.seat, 0);
assert.equal(sharedReply.replyTo, 2);
assert(requests.at(-1).body.messages[0].content.includes("You tied for first"));
assert.deepEqual(JSON.parse(requests.at(-1).body.messages[1].content).closingRemark, ["Sam", "Good game!"]);
assert.equal((await shared.reload()).last_replies.length, 1);
await assert.rejects(shared.post(2));
assert.equal((await shared.reload()).last_words.length, 2);
const count = requests.length;
assert.equal((await finish([10100, 10200, 9300])).state.last_words[0].seat, 1);
assert.equal((await finish([10100, 9000, 9300], false)).state.last_words, undefined);
assert.equal(requests.length, count);
const solo = await finish([10100, 9000, 10200]);
assert.equal((await solo.post(2)).reply.comment, "Well played!");
assert(requests.at(-1).body.messages[0].content.includes("You did not win"));
offline = true;
const fallback = await finish([10100, 9000, 10200]);
assert.ok((await fallback.post(2)).reply.comment);
assert((await finish([10100, 9000, 9300])).state.last_words[0].comment);
offline = false;
ai.configure({ ...config, talk: false });
const quiet = await api("POST", "games", table);
assert(!quiet.can_chat);
await assert.rejects(api("POST", "games/" + quiet.id + "/chat", { seat: null, comment: "Can't send" }));
const step = async () => (await api("POST", "games/" + quiet.id + "/bot-step")).step;
assert.equal((await step()).chat, undefined);
assert(!requests.at(-1).body.messages[1].content.includes("Recent banter"));
assert.equal(requests.at(-1).body.response_format.json_schema.schema.properties.comment, undefined);
// A silent LLM still gets the last result, even after subsequent rolls.
const bot = ai.bot("ada");
const players = ["Greta", "Tio", "Siv", "Bosse", "Ada"].map(name => ({ name }));
const g = { active_player: 4, scores: [8200, 10000, 10500, 9400, 9700], entered: Array(5).fill(true),
  trigger_player: 1, final_turns_remaining: 2, turns_completed: 14, pot: 300, dice_remaining: 2,
  available_indices: [4, 5], dice: [1, 6, 1, 6, 1, 2] };
const moves = [{ kept_faces: [1], roll: true, pot_after: 400 }, { kept_faces: [1], roll: false, pot_after: 400 }];
async function inspect(events) {
  await bot.decide(g, players, moves, [], events);
  return requests.at(-1).body.messages[1].content;
}
const bust = { turn: 14, type: "bust", player: 3, lost: 1650 };
const lastPrompt = await inspect([bust, { type: "roll", player: 4 }]);
assert(lastPrompt.includes('PREVIOUS TURN: "Bosse" busted, lost 1650 unbanked points. Banked score unchanged at 9400.'));
assert(lastPrompt.includes("Eliminated from contention"));
assert(lastPrompt.includes('Still to play after you, in order: ["Greta"]'));
assert(lastPrompt.includes("Total pot needed to tie: 800. To take the lead: 850. Still needed to tie before this keep: 500."));
assert(lastPrompt.includes("loses, choose a roll"));
assert(!lastPrompt.includes("Recent banter"));
g.scores[3] = 10500;
const bank = { type: "bank", player: 3, amount: 1100 };
const tie = await inspect([bank]);
assert(tie.includes("banked 1100 points. Banked score now 10500."));
assert(!tie.includes("Eliminated"));
g.trigger_player = 3;
g.final_turns_remaining = 4;
g.scores[1] = 9000;
g.scores[2] = 8800;
assert((await inspect([bank])).includes("This bank started the final round."));
g.trigger_player = null;
g.scores[3] = 9100;
assert(!(await inspect([bust])).includes("No turns left"));
assert(!(await inspect([])).includes("PREVIOUS TURN"));
invalid = true;
assert.equal((await step()).agent_error, true);
invalid = false;
offline = true;
assert.equal((await step()).agent_error, true);
ai.configure({ enabled: false });
const last = requests.length;
assert.equal((await step()).agent_error, true);
assert.equal(requests.length, last);
assert(!(await roster()).some(p => p.kind === "llm"));
console.log("Local AI checks passed", { turns, busts });

// Browser player library and OpenRouter routing. Only use the mock transport.
offline = false;
const legacy = ai.library(config);
assert.equal(legacy[0].id, "custom-ai");
assert.equal(legacy[0].name, "Didi");
assert.equal(legacy[0].voice, "Dry humor");
const local = { id: "guest-l", ...ai.guest({ name: "Doris", voice: "Dry wit", strategy: "Cautious",
  talk: "Quiet", avatar: "farmor", model: "test-local", url: "https://example.org", id: "ada", apiKey: "fake" }) };
const cloud = { id: "guest-r", ...ai.guest({ name: "Ragnar", voice: "Confident Viking", strategy: "Aggressive",
  provider: "openrouter", model: "lab/model:free", talk: "Lively" }) };
assert.equal(local.id, "guest-l");
assert(!("url" in local || "apiKey" in local));
for (const bad of [{ avatar: "../test" }, { provider: "unknown" }, { strategy: "constructor" }, { talk: "bad" },
  { model: "paid/model" }, { model: "model:free,paid" }, { name: " " }, { voice: "sk-or-credential" }]) {
  assert.throws(() => ai.guest({ ...cloud, ...bad }));
}
const mixed = { ...config, routerEnabled: true, routerKey: "sk-or-test-only", routerModel: "openrouter/free",
  guests: [local, cloud, { ...cloud, id: "guest-auto", model: "" }] };
ai.configure(mixed);
assert.equal(ai.personas().length, 6);
assert.equal(ai.personas().find(p => p.id === "guest-auto").model, "openrouter/free");
assert(!JSON.stringify(ai.personas()).includes(mixed.routerKey));
const at = requests.length;
await ai.bot(local.id).decide(g, players, moves, []);
await ai.bot(cloud.id).decide(g, players, moves, [{ turn: g.turns_completed + 1, seat: 4, comment: "Hi" }]);
const [here, there] = requests.slice(at);
assert.equal(here.url, config.url + "/chat/completions");
assert.equal(here.options.headers.Authorization, undefined);
assert.equal(here.body.model, "test-local");
assert.equal(here.body.response_format.json_schema.schema.properties.comment, undefined);
assert(here.body.messages[1].content.includes("Prefer banking"));
assert.equal(there.url, "https://openrouter.ai/api/v1/chat/completions");
assert.equal(there.options.headers.Authorization, "Bearer " + mixed.routerKey);
assert.equal(there.options.redirect, "error");
assert.equal(there.body.model, cloud.model);
assert(there.body.messages[1].content.includes("Confident Viking"));
assert(there.body.response_format.json_schema.schema.properties.comment);
const round = await api("POST", "games", { seed: 777, human_names: [], opponents: [cloud.id,local.id] });
assert.equal(round.players[0].provider, "openrouter");
assert.equal(round.players[1].provider, "local");
assert(![...saved.values()].some(s => s.includes(mixed.routerKey)));
const beforeInvalid = requests.length;
await assert.rejects(ai.test({ ...mixed, provider: "openrouter", routerModel: "paid/model" }));
assert.equal(requests.length, beforeInvalid);
ai.configure({ ...mixed, routerEnabled: false });
assert(!ai.personas().some(p => p.provider === "openrouter"));
ai.configure({ ...mixed, enabled: false });
assert(ai.personas().every(p => p.provider === "openrouter"));
assert.equal(ai.personas().find(p => p.id === "ada").model, "openrouter/free");
console.log("Player library and provider checks passed");
limited = true;
const beforeLimit = requests.length;
const fallbackStep = await api("POST", "games/" + round.id + "/bot-step");
assert.equal(fallbackStep.step.agent_error, true);
await assert.rejects(ai.bot(cloud.id).decide(g, players, moves, []), /limit reached/);
assert.equal(requests.length, beforeLimit + 1);
console.log("Rate limit fallback passed");
