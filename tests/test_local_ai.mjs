// Run without llama.cpp or network access using node tests/test_local_ai.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const requests = [], saved = new Map();
let invalid = false, offline = false;
async function mockFetch(url, options) {
  const body = options.body && JSON.parse(options.body);
  requests.push({ url, options, body });
  if (offline) throw new TypeError("Offline");
  if (url.endsWith("/models")) return Response.json({ data: [{ id: "default" }, { id: "second" }] });
  const props = body.response_format.json_schema.schema.properties;
  const answer = {};
  if (props.move) answer.move = invalid ? 999 : props.move.maximum; // best bank if available
  if (props.comment) answer.comment = props.move ? `Remark #${requests.length}!` : "Ouch!";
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
assert.equal(requests.length - gameStart, turns + busts);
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
ai.configure({ ...config, talk: false });
const quiet = await api("POST", "games", table);
const step = async () => (await api("POST", "games/" + quiet.id + "/bot-step")).step;
assert.equal((await step()).chat, undefined);
assert(!requests.at(-1).body.messages[1].content.includes("Recent banter"));
assert.equal(requests.at(-1).body.response_format.json_schema.schema.properties.comment, undefined);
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
