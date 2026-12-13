// Compare the JS engine with the Python bots: node tests/test_engine.mjs
// testcases.json contains reference moves and probabilities from the Python bots.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
await import(join(here, "..", "web", "v32.js"));
await import(join(here, "..", "web", "engine.js"));
const T = globalThis.TioLocal;
let v32Loads = 0;
T.setLoader(async (p, bin) => {
  if (p.includes("v32_siv_77500")) v32Loads++;
  const buf = readFileSync(join(here, "..", "web", p));
  return bin ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : JSON.parse(buf.toString());
});
const { SELECTIONS, NUM_ACTIONS, DuelGame, createBot } = T._internal;

let fail = 0;
const check = (ok, msg) => { if (!ok) { fail++; console.log("FAIL", msg); } };
check(NUM_ACTIONS === 228, `NUM_ACTIONS ${NUM_ACTIONS}`);

const cases = JSON.parse(readFileSync(join(here, "testcases.json")));
const bots = {};
for (const p of ["tio", "lillan", "sixten", "gambler", "farmor"]) bots[p] = await createBot(p, 0);

const refs = JSON.parse(readFileSync(join(here, "v32_moves.json")));
check(v32Loads === 0, "V32 should load only when selected");
bots.v32 = await createBot("v32", 0);
await createBot("v32", 1);
check(v32Loads === 1, "V32 weights should be shared");
check(refs.length === cases.length, "V32 fixture count");

// Märta samples different risks, but never sacrifices points for the same roll.
const marta = await createBot("marta", 42);
const choice = new DuelGame(1, 2);
choice.dice = [1, 6, 2, 2, 3, 4];
const options = () => marta.evaluateMoves(choice).map(([a]) =>
  SELECTIONS[a >> 1].join("") + (a & 1 ? "R" : "B")).sort().join(",");
check(options() === "100000R,100001R", "Märta should keep the one or both before entry");
choice.entered[0] = true;
choice.scores[0] = 1200;
choice.has_bonus = false;
check(options() === "100000R,100001B,100001R", "Märta should bank both or choose between two rolls");
choice.dice = [1, 1, 1, 6, 6, 6];
check(options() === "100000R,200000R,300000R,300001R,300002R,300003B,300003R",
  "Märta should compare triples by score and keep hot dice available");
check(bots.tio.evaluateMoves(choice).length === choice.legalActions().length, "Tio still evaluates every move");
choice.bonus_pending = true;
choice.entered[0] = false;
choice.has_bonus = true;
choice.pot = 1100;
choice.dice = [2, 2, 3, 3, 4, 4];
check(marta.evaluateMoves(choice).length === 2, "Märta can still use a bonus or bank the pot");

// A single six used to outrank three ones at larger tables. Allow either
// banking or rolling, with or without the six, but keep the triple.
for (let seats = 2; seats <= 6; seats++) {
  for (const [entered, bonus] of [[false, true], [false, false], [true, false]]) {
    for (const saved of [0, 2]) {
      const g = new DuelGame(1, seats);
      g.dice = [1, 1, 1, 6, 6, 6];
      if (saved) {
        g.saved.fill(true, 4);
        g.pot = 100;
      } else {
        g.dice.splice(4, 2, 2, 3);
      }
      g.entered.fill(entered);
      g.scores.fill(entered ? 2500 : 0);
      g.has_bonus = bonus;
      const keep = SELECTIONS[bots.lillan.chooseAction(g) >> 1];
      check(keep[0] === 3, `Lillan dropped triple ones: seats=${seats} entered=${entered} bonus=${bonus} saved=${saved}`);
    }
  }
}

let maxErr = 0, nAct = 0;
const t0 = performance.now();
for (const [ci, c] of cases.entries()) {
  const g = new DuelGame(1, c.num_players);
  Object.assign(g, {
    scores: c.scores, entered: c.entered, active_player: c.active_player, trigger_player: c.trigger_player,
    final_turns_remaining: c.final_turns_remaining, pot: c.pot, has_bonus: c.has_bonus,
    bonus_pending: c.bonus_pending, dice: c.dice, saved: c.saved,
  });
  c.actions.v32 = refs[ci].action;
  c.moves.v32 = refs[ci].moves;
  for (const [p, want] of Object.entries(c.actions)) {
    const got = bots[p].chooseAction(g);
    nAct++;
    check(got === want, `case ${ci} ${p}: js ${got} py ${want}`);
  }
  for (const [p, moves] of Object.entries(c.moves)) {
    const js = new Map(bots[p].evaluateMoves(g));
    check(js.size === moves.length, `case ${ci} ${p}: ${js.size} moves vs ${moves.length}`);
    for (const [a, v] of moves) maxErr = Math.max(maxErr, Math.abs((js.get(a) ?? 9) - v));
  }
}
const ms = performance.now() - t0;
check(maxErr < 1e-4, `max win-prob error ${maxErr}`);
console.log(`${cases.length} positions, ${nAct} decisions, max win-prob diff ${maxErr.toExponential(2)}, ${(ms / cases.length).toFixed(1)} ms/position`);

// Full games through the API, bots only on the other seats.
const t1 = performance.now();
let games = 0;
for (let i = 0; i < 7; i++) {
  const count = [1, 1, 1, 1, 0, 3, 6][i];
  const config = i < 4 ? {} : { human_names: Array(count).fill("Alex"), opponents: Array(6 - count).fill("farmor") };
  let st = await T.api("POST", "games", { opponents: ["tio", "marta", "lasse", "farmor", "gambler"].slice(0, 1 + i), human_seat: "last", seed: i, ...config });
  check(st.players.filter(p => p.is_human).length === count, "human count");
  check(new Set(st.players.map(p => p.name)).size === st.players.length, "unique names");
  let guard = 0;
  while (!st.terminal && guard++ < 5000) {
    check(st.is_human_turn === st.players[st.active_player].is_human, "turn owner");
    if (st.is_human_turn) {
      if (st.bonus_pending) st = (await T.api("POST", `games/${st.id}/action`, { action: "roll" })).state;
      else {
        const h = (await T.api("POST", `games/${st.id}/hint`)).hint;
        st = (await T.api("POST", `games/${st.id}/action`, { indices: h.kept_indices, action: h.roll ? "roll" : "bank" })).state;
      }
    } else st = (await T.api("POST", `games/${st.id}/bot-step`)).state;
  }
  check(st.terminal, `api game ${i} did not finish`);
  games++;
}
console.log(`${games} API games in ${((performance.now() - t1) / 1000).toFixed(1)} s`);
console.log(fail ? `${fail} FAILURES` : "all ok");
process.exit(fail ? 1 : 0);
