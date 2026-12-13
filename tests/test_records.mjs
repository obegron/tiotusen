// Run with node tests/test_records.mjs
import assert from "node:assert/strict";
globalThis.window = globalThis;
await import("../web/records.js");

let saved;
const store = {
  get: (_, fallback) => saved ? JSON.parse(saved) : fallback,
  set: (_, value) => { saved = JSON.stringify(value); },
};
const players = [
  { seat: 0, is_human: true, score: 8500 },
  { seat: 1, persona_id: "lillan", score: 10500 },
  { seat: 2, persona_id: "lillan", score: 3000 },
];
const state = { id: "first", players, turns_completed: 12, winners: [1] };
const events = [
  { type: "turn_start" }, { type: "keep" }, { type: "bonus_reroll" },
  { type: "keep" }, { type: "bust", lost: 650 },
  { type: "turn_start", player: 1 }, { type: "bank", player: 1, amount: 1200 },
  { type: "turn_start" }, { type: "bust", lost: 100 },
  { type: "turn_start" }, { type: "keep", hot_dice: true }, { type: "keep" },
  { type: "bonus_offer" }, { type: "bank", amount: 8500 },
  { type: "turn_start" }, { type: "bust", lost: 500 },
].map((e, i) => ({ player: 0, seq: i + 1, ...e }));
const track = window.TioRecords.track;
track(store, state, events.slice(0, 10));
assert.deepEqual(JSON.parse(saved).players, {});
track(store, state, events.slice(5, 12)); // resumed with overlapping log
state.terminal = true;
track(store, state, events.slice(12));
const first = saved;
track(store, state, events);
assert.equal(saved, first);
const { you, lillan } = JSON.parse(saved).players;
assert.deepEqual(you, {
  wins: 0, losses: 1, ties: 0, score: 8500, margin: 2000, fastest: 12,
  rolls: 2, bank: 8500, bustRun: 2, lost: 650, hot: 1, beforeEntry: 2,
});
assert.equal(lillan.wins, 1);
assert.equal(lillan.losses, 1);
assert.equal(lillan.fastWin, 1);
assert.equal(lillan.bank, 1200);
players[0].score = 10500;
track(store, { ...state, id: "second", winners: [0, 1], turns_completed: 9 }, events);
const second = JSON.parse(saved).players;
assert.equal(second.you.ties, 1);
assert.equal(second.lillan.ties, 1);
assert.equal(second.you.fastest, 9);
assert.equal(second.you.fastWin, 4);
assert.equal(second.you.margin, 2000);
players[1].is_human = true;
track(store, { ...state, id: "shared", terminal: true }, events);
const shared = JSON.parse(saved).players;
assert.deepEqual(shared.you, second.you);
assert.equal(shared.lillan.losses, second.lillan.losses + 1);
console.log("Record checks passed");
