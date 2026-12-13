import { runInThisContext } from "node:vm";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "../web/banter.js";

const saved = new Map();
globalThis.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) };
const load = async (path, binary) => {
  const b = readFileSync(new URL("../web/" + path, import.meta.url));
  return binary ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : JSON.parse(b);
};
async function engine(version) {
  runInThisContext(readFileSync(new URL("../web/engine.js", import.meta.url), "utf8"), { filename: "engine-" + version + ".js" });
  TioLocal.setLoader(load);
  return TioLocal.api;
}

const lines = await load("talk-lines.json");
// A crowded table must not reset a voice's history. A rematch can use
// every line again, but should prefer ones we haven't heard yet.
const drivers = Array.from({ length: 2 }, () => ({ persona_id: "lasse", name: "Lasse" }));
const heard = new Set();
for (const _ of lines.lasse.rattled) {
  const match = new TioBanter(lines, drivers, "lively", 12);
  const quote = match.line(0, 96, "rattled").line;
  assert.ok(!heard.has(quote));
  heard.add(quote);
}
const resumed = new TioBanter(lines, drivers, "lively", 12, undefined, [...heard]);
assert.equal(resumed.line(1, 200, "rattled"), null);
assert.ok(resumed.line(1, 201, "bust"));
assert.ok(new TioBanter(lines, drivers, "lively", 12).line(0, 96, "rattled"));

const players = [{ persona_id: "gambler", name: "Gunnar" }, { persona_id: "farmor", name: "Farmor" }];
const b = new TioBanter(lines, players, "lively", 10);
const g = { turns_completed: 4, num_players: 2, scores: [1500, 1200], trigger_player: null, has_bonus: false };
const move = { seat: 0, pot_after: 600, roll: true };
const boast = b.before(g, move, []);
assert.equal(boast.topic, "boast");
const bust = { type: "bust", player: 0, turn: 5, lost: 600 };
b.observe(bust);
const tease = b.bust(bust, [boast]);
assert.equal(tease.seat, 1);
assert.equal(tease.topic, "tease");
assert.match(tease.comment, /Gunnar/);
g.scores[1] = 1800;
g.turns_completed = 6;
b.observe({ type: "bank", player: 1, turn: 6, amount: 600, score: 1800, snapshot: g });
const reply = b.before(g, { ...move, pot_after: 100 }, [boast, tease]);
assert.equal(reply.target, 1);
assert.equal(reply.mood, "After Farmor");
b.observe({ ...bust, turn: 7 });
assert.equal(b.mood(g, 0), "Rattled");
assert.equal(b.before(g, move, []).topic, "rattled");
g.trigger_player = 1;
assert.equal(b.mood(g, 0), "Last chance");
for (const [comment, topic] of [["hey", "hello"], ["well played", "thanks"], ["I dare you", "reply"]]) {
  assert.equal(b.before(g, move, [{ human: true, turn: 7, seat: null, comment }]).topic, topic);
}

for (const [id, voice] of Object.entries(lines)) {
  if (id === "common") continue;
  const table = new TioBanter(lines, [{ persona_id: id }, { persona_id: id }], "normal", 42);
  for (const [topic, lead, gap] of [["hold", 0, 900], ["steal", 1, 900], ["close", 1, 50], ["tie", 0, 0]]) {
    saved.clear();
    const result = { scores: [11000, 11000 - gap], winners: gap ? [0] : [0,1], trigger_player: lead, turns_completed: 62 };
    const seen = new Set();
    for (const template of voice[topic]) {
      const line = table.closing(result, 0, []);
      assert.ok(voice[topic].some(t => t.replace("{score}", 11000).replace("{margin}", gap) === line));
      assert.ok(!seen.has(line));
      seen.add(line);
    }
    const next = table.closing(result, 0, []);
    if (gap) assert.ok(!seen.has(next));
    else assert.equal(next, [...seen][0]);
  }
}

async function play(banter, reload = false) {
  saved.clear();
  let api = await engine("start");
  let s = await api("POST", "games", { seed: 25, opponents: ["farmor","gambler","lasse"], human_names: [], banter });
  assert.equal(s.can_chat, banter !== "off");
  const path = "games/" + s.id, history = [];
  while (!s.terminal) {
    const { step, events, state } = await api("POST", path + "/bot-step");
    history.push([step.action, ...events.map(({ chat, ...ev }) => ev)]);
    s = state;
    if (reload && history.length === 20) {
      api = await engine("resume");
      s = await api("GET", path);
    }
  }
  const { chat } = await api("GET", path);
  if (banter === "off") assert.deepEqual(chat, []);
  else {
    assert.ok(chat.some(m => m.mood));
    const templates = chat.map(m => m.line).filter(Boolean);
    assert.equal(new Set(templates).size, templates.length);
    assert.deepEqual(chat.filter(m => m.winner).map(m => m.seat), s.winners);
    assert.ok(chat.every(m => !m.comment.includes("{")));
  }
  return { history, chat };
}
const quiet = await play("off"), occasional = await play("normal"), lively = await play("lively");
assert.deepEqual(quiet.history, occasional.history);
assert.deepEqual(quiet.history, lively.history);
assert.deepEqual(await play("lively", true), lively);
console.log("Banter passed", quiet.history.length, "moves, messages", [quiet, occasional, lively].map(x => x.chat.length));

// A human beats the trigger on the final turn, then addresses a rival.
async function humanWin(comment, opponents, scores) {
  saved.clear();
  const api = await engine("start");
  const s = await api("POST", "games", { seed: 7, human_names: ["Sam"], human_seat: "first", opponents, banter: "normal" });
  const key = "tiotusen.local.sessions", snapshot = JSON.parse(saved.get(key));
  Object.assign(snapshot[s.id].game, { scores, entered: [true,true,true], trigger_player: 1,
    final_turns_remaining: 1, active_player: 0, turns_completed: 32, has_bonus: false,
    dice: [1,2,2,3,3,4], saved: Array(6).fill(false), pot: 0 });
  saved.set(key, JSON.stringify(snapshot));
  const call = await engine("resume"), path = "games/" + s.id;
  const { state } = await call("POST", path + "/action", { action: "bank", indices: [0] });
  assert.deepEqual(state.winners, [0]);
  const post = () => call("POST", path + "/last-word", { seat: 0, comment });
  const { reply } = await post();
  assert.equal(reply.replyTo, 0);
  await assert.rejects(post());
  const restored = await (await engine("afterSpeech"))("GET", path);
  assert.deepEqual(restored.last_replies, [reply]);
  assert.equal(restored.last_words.length, 1);
  assert.equal(restored.last_words[0].comment, comment);
  assert.equal(restored.chat.at(-1).comment, reply.comment);
  return reply;
}
const rematch = await humanWin("Farmor, another game?", ["gambler", "farmor"], [10200, 10100, 9500]);
assert.equal(rematch.seat, 2);
assert.equal(rematch.comment, lines.farmor.rematch[0]);
assert.equal((await humanWin("What a night", ["farmor","gambler"], [10200,10100,9500])).seat, 1);
assert.equal((await humanWin("Farmor 2, too easy!", ["farmor","farmor"], [10200,10100,9500])).seat, 2);
console.log("Winner response checks passed");
