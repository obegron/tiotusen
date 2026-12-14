/* TioTusen on-device engine.
 *
 * A JavaScript port of gym_tiotusen (core.py, value_net.py, policies.py, bots.py)
 * and of play/server.py's Session, so the browser UI runs with no server at all.
 * It exposes window.TioLocal.api(method, path, body), which answers the same JSON
 * API as play/server.py. Nothing leaves the device.
 *
 * Also loadable from Node for tests (tests/test_engine.mjs): it then exports to
 * globalThis.TioLocal and model files are read through TioLocal.setLoader().
 */
(function (root) {
  "use strict";

  // ------------------------------------------------------------------ rules
  const TARGET_SCORE = 10000;
  const ENTRY_SCORE = 1000;
  const NUM_DICE = 6;
  const BONUS_BANK_ACTION = 0;
  const BONUS_ROLL_ACTION = 1;

  function scoreCounts(c) {
    let total = 0;
    for (let i = 0; i < 6; i++) total += c[i];
    if (!total) return 0;
    if (total === 6 && c.every((x) => x === 1)) return 2000;
    const rem = c.slice();
    let s = 0;
    for (let i = 0; i < 6; i++) {
      if (rem[i] < 3) continue;
      const base = i === 0 ? 1000 : 100 * (i + 1);
      s += base * 2 ** (rem[i] - 3);
      rem[i] = 0;
    }
    return s + rem[0] * 100 + rem[5] * 50;
  }

  function isCanonical(c) {
    const score = scoreCounts(c);
    if (score <= 0) return false;
    for (let i = 0; i < 6; i++) {
      if (!c[i]) continue;
      const r = c.slice();
      r[i] -= 1;
      if (scoreCounts(r) >= score) return false;
    }
    return true;
  }

  // Same order as itertools.product(range(7), repeat=6) in core.py.
  const SELECTIONS = [];
  for (let n = 0; n < 7 ** 6; n++) {
    const c = [];
    let x = n;
    for (let i = 5; i >= 0; i--) { c[i] = x % 7; x = Math.floor(x / 7); }
    const sum = c.reduce((a, b) => a + b, 0);
    if (sum >= 1 && sum <= NUM_DICE && isCanonical(c)) SELECTIONS.push(c);
  }
  const SEL_INDEX = new Map(SELECTIONS.map((s, i) => [s.join(","), i]));
  const SEL_SCORE = SELECTIONS.map(scoreCounts);
  const SEL_DICE = SELECTIONS.map((s) => s.reduce((a, b) => a + b, 0));
  const NUM_ACTIONS = SELECTIONS.length * 2;

  const encodeAction = (sel, roll) => SEL_INDEX.get(sel.join(",")) * 2 + (roll ? 1 : 0);
  const decodeAction = (a) => [SELECTIONS[a >> 1], (a & 1) === 1];
  const countsFromValues = (vals) => { const c = [0, 0, 0, 0, 0, 0]; for (const v of vals) c[v - 1]++; return c; };
  const fits = (sel, avail) => sel.every((s, i) => s <= avail[i]);
  const scoreValues = (vals) => scoreCounts(countsFromValues(vals));

  // ------------------------------------------------------------------ rng (sfc32, serialisable)
  class Rng {
    constructor(seed) {
      if (seed === null || seed === undefined) {
        const a = new Uint32Array(4);
        if (root.crypto && root.crypto.getRandomValues) root.crypto.getRandomValues(a);
        else for (let i = 0; i < 4; i++) a[i] = (Math.random() * 2 ** 32) >>> 0;
        this.s = Array.from(a);
      } else {
        // splitmix32 expansion of an integer seed
        let x = Number(seed) >>> 0;
        this.s = [];
        for (let i = 0; i < 4; i++) {
          x = (x + 0x9e3779b9) >>> 0;
          let z = x;
          z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
          z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
          this.s.push((z ^ (z >>> 16)) >>> 0);
        }
      }
      for (let i = 0; i < 12; i++) this.next();
    }
    next() {
      let [a, b, c, d] = this.s;
      const t = (((a + b) | 0) + d) | 0;
      d = (d + 1) | 0;
      a = b ^ (b >>> 9);
      b = (c + (c << 3)) | 0;
      c = (c << 21) | (c >>> 11);
      c = (c + t) | 0;
      this.s = [a >>> 0, b >>> 0, c >>> 0, d >>> 0];
      return (t >>> 0) / 4294967296;
    }
    int(lo, hi) { return lo + Math.floor(this.next() * (hi - lo)); } // [lo, hi)
  }

  // ------------------------------------------------------------------ game (core.DuelGame)
  class DuelGame {
    constructor(seed, numPlayers, maxTurns) {
      this.rng = new Rng(seed);
      this.max_turns = maxTurns || 400;
      this.num_players = numPlayers;
      this.on_event = null;
      this.scores = new Array(numPlayers).fill(0);
      this.entered = new Array(numPlayers).fill(false);
      this.active_player = 0;
      this.trigger_player = null;
      this.final_turns_remaining = 0;
      this.terminal = false;
      this.truncated = false;
      this.winners = [];
      this.turns_completed = 0;
      this.pot = 0;
      this.has_bonus = true;
      this.bonus_pending = false;
      this.dice = [1, 1, 1, 1, 1, 1];
      this.saved = [false, false, false, false, false, false];
    }
    static FIELDS = ["max_turns", "num_players", "scores", "entered", "active_player", "trigger_player",
      "final_turns_remaining", "terminal", "truncated", "winners", "turns_completed", "pot", "has_bonus",
      "bonus_pending", "dice", "saved"];
    toJSON() {
      const o = { rng: this.rng.s.slice() };
      for (const f of DuelGame.FIELDS) o[f] = Array.isArray(this[f]) ? this[f].slice() : this[f];
      return o;
    }
    static fromJSON(o) {
      const g = new DuelGame(0, o.num_players, o.max_turns);
      for (const f of DuelGame.FIELDS) g[f] = Array.isArray(o[f]) ? o[f].slice() : o[f];
      g.rng.s = o.rng.slice();
      return g;
    }
    _emit(kind, data) { if (this.on_event) this.on_event(kind, data); }

    reset(opts = {}) {
      this.scores = opts.scores ? opts.scores.slice() : new Array(this.num_players).fill(0);
      this.entered = opts.entered ? opts.entered.slice() : new Array(this.num_players).fill(false);
      this.active_player = opts.starting_player || 0;
      this.trigger_player = null;
      this.final_turns_remaining = 0;
      this.terminal = false;
      this.truncated = false;
      this.winners = [];
      this.turns_completed = 0;
      this._beginTurn();
      this._advanceChance();
    }
    get available_indices() { const o = []; for (let i = 0; i < NUM_DICE; i++) if (!this.saved[i]) o.push(i); return o; }
    get available_counts() { return countsFromValues(this.available_indices.map((i) => this.dice[i])); }
    get dice_remaining() { return this.available_indices.length; }

    actionMasks() {
      const m = new Uint8Array(NUM_ACTIONS);
      if (this.bonus_pending) { m[BONUS_BANK_ACTION] = 1; m[BONUS_ROLL_ACTION] = 1; return m; }
      const avail = this.available_counts;
      const entered = this.entered[this.active_player];
      for (let i = 0; i < SELECTIONS.length; i++) {
        if (!fits(SELECTIONS[i], avail)) continue;
        m[i * 2 + 1] = 1;
        if (entered || this.pot + SEL_SCORE[i] >= ENTRY_SCORE) m[i * 2] = 1;
      }
      return m;
    }
    legalActions() { const m = this.actionMasks(); const o = []; for (let a = 0; a < m.length; a++) if (m[a]) o.push(a); return o; }

    observation() {
      const p = this.active_player;
      const opp = Math.max(...this.scores.filter((_, i) => i !== p));
      return [
        ...this.available_counts.map((c) => c / NUM_DICE),
        Math.min(this.pot / TARGET_SCORE, 2.0),
        this.scores[p] / TARGET_SCORE,
        opp / TARGET_SCORE,
        this.dice_remaining / NUM_DICE,
        +this.entered[p],
        +this.has_bonus,
        +(this.entered[p] || this.pot >= ENTRY_SCORE),
        +(this.trigger_player !== null && this.trigger_player !== p),
      ];
    }
    legacyObservation() {
      const p = this.active_player;
      const opp = Math.max(...this.scores.filter((_, i) => i !== p));
      return [
        ...this.dice, ...this.saved.map((s) => +s),
        this.pot, this.scores[p], +this.entered[p], +this.has_bonus,
        +(this.entered[p] || this.pot >= ENTRY_SCORE), opp, this.dice_remaining,
      ];
    }

    applyAction(action, keepIndices) {
      if (this.terminal) throw new Error("Cannot act after the game is over");
      if (!(action >= 0 && action < NUM_ACTIONS) || !this.actionMasks()[action]) throw new Error(`Illegal action ${action}`);
      if (this.bonus_pending) {
        this.bonus_pending = false;
        if (action === BONUS_BANK_ACTION) return this._bank();
        this.has_bonus = false;
        this._emit("bonus_reroll", { player: this.active_player });
        this._advanceChance();
        return;
      }
      const [sel, roll] = decodeAction(action);
      let indices = keepIndices;
      if (indices) {
        const avail = new Set(this.available_indices);
        const ok = new Set(indices).size === indices.length && indices.every((i) => avail.has(i))
          && countsFromValues(indices.map((i) => this.dice[i])).join(",") === sel.join(",");
        if (!ok) throw new Error(`keep_indices ${indices} do not match action ${action}`);
      } else {
        indices = this.selectionIndices(sel);
      }
      return this._applySelection(sel, roll, indices);
    }
    selectionIndices(sel) {
      const out = [];
      const need = sel.slice();
      for (const i of this.available_indices) {
        const f = this.dice[i] - 1;
        if (need[f] > 0) { out.push(i); need[f]--; }
      }
      if (need.some((x) => x)) throw new Error("Selection did not fit available dice");
      return out;
    }
    translateLegacyAction(action) {
      if (this.bonus_pending) return action & 64 ? BONUS_ROLL_ACTION : BONUS_BANK_ACTION;
      const selected = this.available_indices.filter((i) => action & (1 << i));
      const resolved = resolveLegacySelection(this.dice, selected);
      if (!resolved.length) return null;
      const key = countsFromValues(resolved.map((i) => this.dice[i])).join(",");
      if (!SEL_INDEX.has(key)) return null;
      const canon = SEL_INDEX.get(key) * 2 + (action & 64 ? 1 : 0);
      return this.actionMasks()[canon] ? canon : null;
    }
    _applySelection(sel, roll, indices) {
      const gained = scoreCounts(sel);
      this.pot += gained;
      for (const i of indices) this.saved[i] = true;
      const hot = this.saved.every(Boolean);
      this._emit("keep", { player: this.active_player, indices: indices.slice(), score: gained, roll, hot_dice: hot });
      if (hot) this.saved = [false, false, false, false, false, false];
      if (roll) { this._advanceChance(); return; }
      return this._bank();
    }
    _bank() {
      const p = this.active_player;
      const banked = this.pot;
      this.scores[p] += banked;
      this.entered[p] = true;
      this._emit("bank", { player: p, amount: banked, score: this.scores[p] });
      if (this.trigger_player === null && this.scores[p] >= TARGET_SCORE) {
        this.trigger_player = p;
        this.final_turns_remaining = this.num_players - 1;
        this._emit("final_round", { player: p, score: this.scores[p] });
      }
      this._finishTurn();
      this._advanceChance();
    }
    _beginTurn() {
      this.pot = 0;
      this.bonus_pending = false;
      this.has_bonus = !this.entered[this.active_player];
      this.saved = [false, false, false, false, false, false];
      this._emit("turn_start", { player: this.active_player });
    }
    _advanceChance() {
      while (!this.terminal) {
        const rolled = this.available_indices;
        for (const i of rolled) this.dice[i] = this.rng.int(1, 7);
        this._emit("roll", { player: this.active_player, indices: rolled });
        const avail = this.available_counts;
        if (avail[0] > 0 || avail[5] > 0 || avail.some((c) => c >= 3) || avail.every((c) => c === 1)) return;
        if (this.has_bonus) {
          if (this.entered[this.active_player] || this.pot >= ENTRY_SCORE) {
            this.bonus_pending = true;
            this._emit("bonus_offer", { player: this.active_player, pot: this.pot });
            return;
          }
          this._emit("bonus_reroll", { player: this.active_player });
          this.has_bonus = false;
          continue;
        }
        this._emit("bust", { player: this.active_player, lost: this.pot });
        this.pot = 0;
        this._finishTurn();
      }
    }
    _finishTurn() {
      const fin = this.active_player;
      this.turns_completed++;
      if (this.trigger_player !== null && fin !== this.trigger_player) {
        this.final_turns_remaining--;
        if (this.final_turns_remaining <= 0) { this._finishGame(); return; }
      }
      if (this.turns_completed >= this.max_turns) { this.truncated = true; this._finishGame(); return; }
      this.active_player = (fin + 1) % this.num_players;
      this._beginTurn();
    }
    _finishGame() {
      this.terminal = true;
      const hi = Math.max(...this.scores);
      this.winners = this.scores.map((s, i) => [s, i]).filter(([s]) => s === hi).map(([, i]) => i);
      this._emit("game_over", { winners: this.winners.slice(), truncated: this.truncated });
    }
  }

  function resolveLegacySelection(dice, selected) {
    if (!selected.length) return [];
    const vals = selected.map((i) => dice[i]);
    const full = scoreValues(vals);
    if (full === 0) return [];
    const essential = [];
    selected.forEach((idx, k) => {
      const sub = vals.slice(0, k).concat(vals.slice(k + 1));
      if (scoreValues(sub) < full) essential.push(idx);
    });
    return essential.length ? essential : selected.slice();
  }

  // ------------------------------------------------------------------ V31 value network
  const MAX_SEATS = 6;
  const SCALE = TARGET_SCORE;
  const FEATURE_SIZE = 63;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  class ValueNet {
    constructor(meta, buffer) {
      const H = (this.H = meta.hidden);
      this.L = meta.layers;
      const f = new Float32Array(buffer);
      let o = 0;
      const take = (n) => { const v = f.subarray(o, o + n); o += n; return v; };
      this.inW = take(H * FEATURE_SIZE); this.inB = take(H);
      this.blocks = [];
      for (let i = 0; i < this.L; i++) {
        this.blocks.push({ lnW: take(H), lnB: take(H), w1: take(H * H), b1: take(H), w2: take(H * H), b2: take(H) });
      }
      this.onW = take(H); this.onB = take(H);
      this.outW = take(MAX_SEATS * H); this.outB = take(MAX_SEATS);
      if (o !== f.length) throw new Error(`value net size mismatch: ${o} != ${f.length}`);
    }
    // x: Float32Array(B*inDim) -> Float32Array(B*outDim); y = x W^T + b
    static linear(x, B, inDim, W, b, outDim) {
      const y = new Float32Array(B * outDim);
      for (let r = 0; r < B; r++) {
        const xo = r * inDim, yo = r * outDim;
        for (let j = 0; j < outDim; j++) {
          const wo = j * inDim;
          let s0 = 0, s1 = 0, s2 = 0, s3 = 0, k = 0;
          for (; k + 3 < inDim; k += 4) {
            s0 += x[xo + k] * W[wo + k]; s1 += x[xo + k + 1] * W[wo + k + 1];
            s2 += x[xo + k + 2] * W[wo + k + 2]; s3 += x[xo + k + 3] * W[wo + k + 3];
          }
          for (; k < inDim; k++) s0 += x[xo + k] * W[wo + k];
          y[yo + j] = s0 + s1 + s2 + s3 + b[j];
        }
      }
      return y;
    }
    static layerNorm(h, B, H, w, b) {
      const y = new Float32Array(B * H);
      for (let r = 0; r < B; r++) {
        const o = r * H;
        let m = 0; for (let k = 0; k < H; k++) m += h[o + k]; m /= H;
        let v = 0; for (let k = 0; k < H; k++) { const d = h[o + k] - m; v += d * d; } v /= H;
        const inv = 1 / Math.sqrt(v + 1e-5);
        for (let k = 0; k < H; k++) y[o + k] = (h[o + k] - m) * inv * w[k] + b[k];
      }
      return y;
    }
    static silu(x) { for (let i = 0; i < x.length; i++) x[i] = x[i] / (1 + Math.exp(-x[i])); return x; }

    // states: array of relative states -> array of win-probability arrays (length n)
    values(states) {
      const B = states.length;
      if (!B) return [];
      const H = this.H;
      const x = new Float32Array(B * FEATURE_SIZE);
      states.forEach((st, r) => x.set(features(st), r * FEATURE_SIZE));
      const h = ValueNet.linear(x, B, FEATURE_SIZE, this.inW, this.inB, H);
      for (const bl of this.blocks) {
        const t = ValueNet.layerNorm(h, B, H, bl.lnW, bl.lnB);
        const u = ValueNet.silu(ValueNet.linear(t, B, H, bl.w1, bl.b1, H));
        const v = ValueNet.linear(u, B, H, bl.w2, bl.b2, H);
        for (let i = 0; i < h.length; i++) h[i] += v[i];
      }
      const z = ValueNet.silu(ValueNet.layerNorm(h, B, H, this.onW, this.onB));
      const logits = ValueNet.linear(z, B, H, this.outW, this.outB, MAX_SEATS);
      return states.map((st, r) => {
        const l = Array.from(logits.subarray(r * MAX_SEATS, r * MAX_SEATS + st.n));
        const mx = Math.max(...l);
        const e = l.map((v) => Math.exp(v - mx));
        const s = e.reduce((a, c) => a + c, 0);
        return e.map((v) => v / s);
      });
    }
  }

  function features(st) {
    const n = st.n, sc = st.scores, potRaw = st.pot;
    const mask = [0, 1, 2, 3, 4, 5].map((k) => (k < n ? 1 : 0));
    const pot = potRaw / SCALE, my = sc[0] / SCALE;
    let mo = -1e9;
    for (let k = 1; k < n; k++) mo = Math.max(mo, sc[k]);
    const maxOpp = Math.max(mo, 0) / SCALE;
    const hasTrig = st.trigger >= 0 ? 1 : 0;
    const f = [];
    for (let k = 0; k < 6; k++) f.push(k === st.ndice - 1 ? 1 : 0);
    f.push(st.bonus, Math.max(st.entered[0], potRaw >= ENTRY_SCORE ? 1 : 0));
    for (let k = 0; k < 5; k++) f.push(k === n - 2 ? 1 : 0);
    f.push(hasTrig, st.final_rem / 5.0, Math.min(pot, 2.0), Math.min(my + pot, 2.5),
      clamp((TARGET_SCORE - sc[0] - potRaw) / SCALE, -0.5, 1.0), Math.min(maxOpp, 2.5),
      clamp(maxOpp - my - pot, -1.5, 1.5), Math.sqrt(Math.max(pot, 0)));
    f.push(...mask);
    for (let k = 0; k < 6; k++) f.push(Math.min(sc[k] / SCALE, 2.5) * mask[k]);
    for (let k = 0; k < 6; k++) f.push(st.entered[k] * mask[k]);
    for (let k = 0; k < 6; k++) f.push(k === st.trigger ? 1 : 0);
    for (let k = 0; k < 6; k++) f.push(k >= 1 && k < st.final_rem && st.trigger >= 0 ? 1 : 0);
    for (let k = 0; k < 6; k++) f.push(clamp((sc[k] - sc[0]) / SCALE, -1.5, 1.5) * mask[k]);
    for (let k = 0; k < 6; k++) f.push(clamp((sc[k] - sc[0] - potRaw) / SCALE, -1.5, 1.5) * mask[k]);
    return f;
  }

  const rotate = (x, n, shift) => x.map((v, k) => (k < n ? x[(((k + shift) % n) + n) % n] : v));

  function terminalValues(scores, n) {
    const s = scores.slice(0, n);
    const best = Math.max(...s);
    const w = s.map((v) => (v === best ? 1 : 0));
    const t = w.reduce((a, b) => a + b, 0);
    return w.map((v) => v / t);
  }

  function stateFromGame(g) {
    const n = g.num_players, me = g.active_player;
    const scores = [0, 0, 0, 0, 0, 0], entered = [0, 0, 0, 0, 0, 0];
    for (let k = 0; k < n; k++) { scores[k] = g.scores[(me + k) % n]; entered[k] = +g.entered[(me + k) % n]; }
    const trig = g.trigger_player === null ? -1 : (((g.trigger_player - me) % n) + n) % n;
    return { n, scores, entered, trigger: trig, final_rem: g.trigger_player === null ? 0 : g.final_turns_remaining,
      pot: g.pot, ndice: g.dice_remaining, bonus: +g.has_bonus };
  }

  // end_turn(): next player's pre-roll state, or the terminal result (relative to the current player).
  function endTurn(st, newScore, banked) {
    const n = st.n;
    const scores = st.scores.slice(); scores[0] = newScore;
    const entered = st.entered.slice(); entered[0] = Math.max(entered[0], banked ? 1 : 0);
    const hasTrig = st.trigger >= 0;
    const newTrig = !hasTrig && newScore >= TARGET_SCORE;
    const finalRem = newTrig ? n - 1 : hasTrig ? st.final_rem - 1 : st.final_rem;
    const trigger = newTrig ? 0 : st.trigger;
    if (hasTrig && finalRem <= 0) return { terminal: terminalValues(scores, n) };
    const ent = rotate(entered, n, 1);
    return {
      next: { n, scores: rotate(scores, n, 1), entered: ent, trigger: trigger >= 0 ? (((trigger - 1) % n) + n) % n : -1,
        final_rem: finalRem, pot: 0, ndice: NUM_DICE, bonus: 1 - ent[0] },
    };
  }

  // Evaluate a list of "jobs": {roll: state} -> own value of state, {bank: [st, newScore]} -> own value after banking.
  function evalJobs(net, jobs) {
    const batch = [], idx = [];
    const out = jobs.map((j, i) => {
      if (j.roll) { idx.push([i, 0]); batch.push(j.roll); return null; }
      const r = endTurn(j.bank[0], j.bank[1], true);
      if (r.terminal) return r.terminal[0];
      // value of the next player's state, rotated back: own seat is the last relative seat.
      idx.push([i, r.next.n - 1]); batch.push(r.next);
      return null;
    });
    const vals = net.values(batch);
    idx.forEach(([i, seat], b) => { out[i] = vals[b][seat]; });
    return out;
  }

  class ValueAgent {
    constructor(net, opts = {}) {
      this.net = net;
      this.temperature = opts.temperature || 0;
      this.skipDominated = opts.skipDominated || false;
      this.roll_bonus = opts.roll_bonus || 0;
      this.rng = new Rng(opts.seed);
    }
    evaluateMoves(g) {
      const base = stateFromGame(g);
      if (g.bonus_pending) {
        const v = evalJobs(this.net, [{ bank: [base, base.scores[0] + base.pot] }, { roll: { ...base, bonus: 0 } }]);
        return [[BONUS_BANK_ACTION, v[0]], [BONUS_ROLL_ACTION, v[1]]];
      }
      let rolls = [], banks = [];
      for (const a of g.legalActions()) {
        const s = a >> 1;
        let left = g.dice_remaining - SEL_DICE[s];
        if (left === 0) left = NUM_DICE;
        (a & 1 ? rolls : banks).push([a, SEL_SCORE[s], left]);
      }
      // Each roll with the same dice count has identical odds. Banks end
      // the turn regardless of how many dice were kept.
      if (this.skipDominated) {
        const best = new Map();
        for (const [, score, left] of rolls) best.set(left, Math.max(best.get(left) || 0, score));
        const bankMax = Math.max(...banks.map(([, score]) => score));
        rolls = rolls.filter(([, score, left]) => score === best.get(left));
        banks = banks.filter(([, score]) => score === bankMax);
      }
      const actions = rolls.concat(banks);
      const jobs = rolls.map(([, add, left]) => ({ roll: { ...base, pot: base.pot + add, ndice: left } }))
        .concat(banks.map(([, add]) => ({ bank: [base, base.scores[0] + base.pot + add] })));
      const vals = evalJobs(this.net, jobs);
      return actions.map(([a], i) => [a, vals[i]]);
    }
    chooseFrom(moves) {
      if (this.roll_bonus) moves = moves.map(([a, v]) => [a, a & 1 ? v + this.roll_bonus : v]);
      if (this.temperature <= 0) {
        let best = moves[0];
        for (const m of moves) if (m[1] > best[1]) best = m;
        return best[0];
      }
      const mx = Math.max(...moves.map((m) => m[1]));
      const p = moves.map((m) => Math.exp((m[1] - mx) / this.temperature));
      const tot = p.reduce((a, b) => a + b, 0);
      let r = this.rng.next() * tot;
      for (let i = 0; i < moves.length; i++) { r -= p[i]; if (r <= 0) return moves[i][0]; }
      return moves[moves.length - 1][0];
    }
    chooseAction(g) { return this.chooseFrom(this.evaluateMoves(g)); }
  }

  // ------------------------------------------------------------------ rule bot (policies.ThresholdPolicy)
  class ThresholdPolicy {
    constructor(bankThreshold, preservation, pressure) {
      this.bank_threshold = bankThreshold; this.preservation = preservation; this.pressure = pressure;
    }
    chooseAction(g) {
      const legal = g.legalActions();
      const banks = legal.filter((a) => a % 2 === 0), rolls = legal.filter((a) => a % 2 === 1);
      if (!rolls.length) return this._best(g, banks, false);
      const p = g.active_player;
      const opp = Math.max(...g.scores.filter((_, i) => i !== p));
      const bestBank = banks.length ? this._best(g, banks, false) : null;
      const bestRoll = this._best(g, rolls, true);
      if (bestBank === null) return bestRoll;
      const bankTotal = g.pot + (g.bonus_pending ? 0 : SEL_SCORE[bestBank >> 1]);
      const banked = g.scores[p] + bankTotal;
      if (g.trigger_player !== null && g.trigger_player !== p) return banked > opp ? bestBank : bestRoll;
      if (banked >= 10000) return bestBank;
      let th = this.bank_threshold;
      if (opp >= 8500 && g.scores[p] < opp) th = Math.trunc(th * this.pressure);
      if (g.scores[p] >= 8500) th = Math.min(th, Math.max(100, 10000 - g.scores[p]));
      return bankTotal >= th ? bestBank : bestRoll;
    }
    _best(g, actions, rolling) {
      const util = (a) => {
        const s = a >> 1;
        let rem = g.dice_remaining - SEL_DICE[s];
        if (rem === 0) rem = 6;
        return [SEL_SCORE[s] + (rolling ? this.preservation * rem : 0), SEL_SCORE[s], -SEL_DICE[s]];
      };
      let best = actions[0], bu = util(best);
      for (const a of actions.slice(1)) {
        const u = util(a);
        if (u[0] > bu[0] || (u[0] === bu[0] && (u[1] > bu[1] || (u[1] === bu[1] && u[2] > bu[2])))) { best = a; bu = u; }
      }
      return best;
    }
  }
  const RULES = {
    cautious: new ThresholdPolicy(300, 65, 1.4),
    balanced: new ThresholdPolicy(500, 80, 1.5),
    pressing: new ThresholdPolicy(750, 95, 1.8),
  };

  // ------------------------------------------------------------------ PPO policy MLPs (tanh)
  function mlpLogits(model, obs) {
    let h = obs;
    model.layers.forEach((l, i) => {
      const y = l.b.map((b, j) => { let s = b; const w = l.w[j]; for (let k = 0; k < h.length; k++) s += w[k] * h[k]; return s; });
      h = i < model.layers.length - 1 ? y.map(Math.tanh) : y;
    });
    return h;
  }
  class MaskedPPOBot {
    constructor(model) { this.model = model; }
    chooseAction(g) {
      const logits = mlpLogits(this.model, g.observation());
      const m = g.actionMasks();
      let best = -1;
      for (let a = 0; a < m.length; a++) if (m[a] && (best < 0 || logits[a] > logits[best])) best = a;
      return best;
    }
  }
  class LegacyPPOBot {
    constructor(model) { this.model = model; }
    chooseAction(g) {
      const logits = mlpLogits(this.model, g.legacyObservation());
      let best = 0;
      for (let a = 1; a < logits.length; a++) if (logits[a] > logits[best]) best = a;
      const canon = g.translateLegacyAction(best);
      return canon !== null ? canon : RULES.pressing.chooseAction(g);
    }
  }

  // ------------------------------------------------------------------ personas
  const PERSONAS = [
    { id: "tio", accent: "#c9a227", name: "Tio", title: "The Champion", strength: 5, kind: "value", source: "v31_champion",
      blurb: "Weighs every keep-or-bank decision by its true winning chance. Rarely makes a mistake.",
      style: "Precise, adapts risk to the scoreboard", model: "V31 afterstate value network (TD-learned, exact dice expectations)" },
    { id: "marta", accent: "#3d6fb4", name: "Märta", title: "The Professor", strength: 4, kind: "value", source: "v31_champion", temperature: 0.01, skipDominated: true,
      blurb: "Studied under Tio and knows the numbers, but trusts her gut now and then. Strong and a little unpredictable.",
      style: "Thoughtful, occasionally whimsical", model: "V31 champion network, moves sampled at temperature 0.01" },
    { id: "sixten", accent: "#c8642c", name: "Sixten", title: "The Veteran", strength: 2, kind: "masked", source: "sixten",
      blurb: "Old league champion. Solid fundamentals, a bit stubborn about banking.",
      style: "Steady, pressure-aware", model: "V29 masked PPO champion" },
    { id: "lillan", accent: "#4f9d8f", name: "Lillan", title: "The Apprentice", strength: 3, kind: "value", source: "v31_apprentice",
      blurb: "Lillan has learned to spot big combinations, but she still likes to take a chance.",
      style: "Eager, opportunistic", model: "V31 snapshot (stage 3, 80 min)" },
    { id: "farmor", accent: "#a0607e", name: "Farmor", title: "The Grandmother", strength: 3, kind: "rule", source: "cautious",
      blurb: "Banks as soon as she has 300. Never busts big, and grinds down anyone careless.",
      style: "Very cautious", model: "Rule bot: bank at 300" },
    { id: "gambler", accent: "#b8323a", name: "Gunnar", title: "The Gambler", strength: 1, kind: "legacy", source: "gambler",
      blurb: "Hates banking. Keeps rolling for the big pot and lives with the busts.",
      style: "Reckless", model: "Legacy PPO v8 (bitmask actions)" },
    { id: "lasse", accent: "#8e5bd0", name: "Lasse", title: "The Daredevil", strength: 4, kind: "value", source: "v31_champion", roll_bonus: 0.018,
      blurb: "Knows the odds as well as Tio, but always believes the next roll is the one. Busts a lot, banks big.",
      style: "Calculated risk-taker", model: "V31 champion network with a +1.8% win-chance bias toward rolling again" },
  ];
  if (root.V32Web) PERSONAS.splice(1, 0, root.V32Web.persona);
  const roster = () => PERSONAS.concat(root.TioAI?.personas() || []);
  const personaById = (id) => roster().find((p) => p.id === id);
  function personaDicts() {
    return roster().map((p, i) => [p, i]).sort((a, b) => b[0].strength - a[0].strength || a[1] - b[1]).map(([p]) => ({
      id: p.id, name: p.name, title: p.title, blurb: p.blurb, strength: p.strength, style: p.style, model: p.model,
      kind: p.kind, provider: p.provider, avatar: p.avatar || `${p.id}.svg`, accent: p.accent, avatar_url: "avatars/" + (p.avatar || `${p.id}.svg`), can_think: p.kind === "value",
    }));
  }

  // Model files, loaded once and shared by all bots.
  let loader = async (path, binary) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`Could not load ${path} (${res.status})`);
    return binary ? res.arrayBuffer() : res.json();
  };
  const modelCache = new Map();
  function loadModel(kind, name) {
    const key = `${kind}:${name}`;
    if (!modelCache.has(key)) {
      const p = name === root.V32Web?.persona.source
        ? loader(`models/${name}.bin`, true).then(b => new root.V32Web.Challenger(b, ValueNet))
        : kind === "value"
        ? Promise.all([loader(`models/${name}.json`, false), loader(`models/${name}.bin`, true)]).then(([m, b]) => new ValueNet(m, b))
        : loader(`models/${name}.json`, false);
      p.catch(() => modelCache.delete(key));
      modelCache.set(key, p);
    }
    return modelCache.get(key);
  }
  async function createBot(pid, seed) {
    const p = personaById(pid);
    if (!p) throw new Error("Player unavailable. Check AI players and their connections.");
    if (p.kind === "llm") return root.TioAI.bot(pid);
    if (p.kind === "value") return new ValueAgent(await loadModel("value", p.source), { temperature: p.temperature, skipDominated: p.skipDominated, roll_bonus: p.roll_bonus, seed });
    if (p.kind === "masked") return new MaskedPPOBot(await loadModel("ppo", p.source));
    if (p.kind === "legacy") return new LegacyPPOBot(await loadModel("ppo", p.source));
    if (p.kind === "rule") return { chooseAction: (g) => RULES[p.source].chooseAction(g) };
    throw new Error(p.kind);
  }

  // ------------------------------------------------------------------ session (play/server.py)
  const MAX_LOG = 400;
  const MAX_PLAYERS = 6;
  const HINT_PERSONA = "tio";
  const STORAGE_KEY = "tiotusen.local.sessions";
  const MAX_SAVED = 4;

  class ApiError extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

  function explainIllegal(c) {
    const total = c.reduce((a, b) => a + b, 0);
    if (!total) return "Select at least one scoring die (1s, 6s, three of a kind, or a 1-6 straight).";
    const score = scoreCounts(c);
    if (!score) return "Those dice don't score. Only 1s (100), 6s (50), three or more of a kind, or a full 1-6 straight score.";
    const dead = [];
    for (let i = 0; i < 6; i++) {
      if (!c[i]) continue;
      const r = c.slice(); r[i]--;
      if (scoreCounts(r) >= score) dead.push(`${i + 1}s`);
    }
    if (dead.length) return `Every kept die must add to the score: the ${dead.join(", ")} in your selection don't count. Unselect them (or make it three of a kind).`;
    return "That selection isn't a legal keep.";
  }
  const fmtNum = (n) => Number(n).toLocaleString("en-US");

  class Session {
    static async create(opponents, humanSeat, seed, name, names = [name], banter = "off") {
      if (!Array.isArray(names) || !names.every(x => typeof x === "string")) throw new ApiError("human_names must be a list of names.");
      const n = opponents.length + names.length;
      if (n < 2 || n > MAX_PLAYERS) throw new ApiError(`Choose 2–${MAX_PLAYERS} players including bots.`);
      for (const pid of opponents) if (!personaById(pid)) throw new ApiError(`Unknown persona '${pid}'.`);
      names = names.map((x, i) => x.trim().slice(0, 24) || (names.length === 1 ? "You" : `Player ${i + 1}`));
      const humans = new Map();
      if (humanSeat == null || humanSeat === "random" || humanSeat === "") {
        const rng = new Rng(seed);
        const open = Array.from({ length: n }, (_, i) => i);
        for (const player of names) humans.set(open.splice(rng.int(0, open.length), 1)[0], player);
      } else {
        const start = humanSeat === "first" ? 0 : humanSeat === "last" ? opponents.length : Number(humanSeat);
        if (!Number.isInteger(start) || start < 0 || start > opponents.length) throw new ApiError("Human seats must fit at the table.");
        names.forEach((player, i) => humans.set(start + i, player));
      }
      const s = new Session();
      s.id = Array.from({ length: 12 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");
      s.seed = seed;
      s.config = { opponents: opponents.slice(), human_seat: humanSeat, seed, name, human_names: names, banter };
      s.human_seat = names.length === 1 ? humans.keys().next().value : null;
      s.players = [];
      const personas = Object.fromEntries(personaDicts().map((p) => [p.id, p]));
      const it = opponents[Symbol.iterator]();
      for (let i = 0; i < n; i++) {
        if (humans.has(i)) {
          s.players.push({ seat: i, name: humans.get(i), persona_id: null, title: "Human", is_human: true,
            avatar_url: "avatars/human.svg", accent: "#3d7bd9", strength: null, can_think: false });
          continue;
        }
        const p = personas[it.next().value];
        s.players.push({ seat: i, name: p.name, persona_id: p.id, title: p.title, is_human: false, local_ai: p.kind === "llm", provider: p.provider,
          avatar_url: p.avatar_url, accent: p.accent, strength: p.strength, can_think: p.can_think });
      }
      const seen = new Set();
      for (const pl of s.players) {
        const base = pl.name;
        let suffix = 2;
        while (seen.has(pl.name)) pl.name = `${base} ${suffix++}`;
        seen.add(pl.name);
      }
      await s._makeBots();
      s.chat = [];
      s.events = [];
      s.seq = 0;
      s.game = new DuelGame(seed, n, 200 * n);
      s.game.on_event = (k, d) => s._onEvent(k, d);
      s.game.reset({ starting_player: 0 });
      return s;
    }
    async _makeBots(memory, spoken) {
      this.bots = {};
      for (const pl of this.players) {
        if (pl.is_human) continue;
        if (pl.local_ai) pl.provider = personaById(pl.persona_id)?.provider;
        const botSeed = this.seed === null || this.seed === undefined ? null : this.seed * 31 + pl.seat;
        this.bots[pl.seat] = await createBot(pl.persona_id, botSeed);
      }
      this.hint_bot = null;
      const mode = this.config.banter;
      if (root.TioBanter && ["normal", "lively"].includes(mode) &&
          this.players.some(p => !p.is_human && !p.local_ai) &&
          (!this.players.some(p => p.local_ai) || root.TioAI?.talkEnabled())) {
        try {
          const lines = await loader("talk-lines.json", false);
          this.banter = new root.TioBanter(lines, this.players, mode, this.seed ?? this.id, memory, spoken);
        } catch (error) {
          console.warn("Bot banter unavailable", error);
        }
      }
    }
    toJSON() {
      return { id: this.id, seed: this.seed, config: this.config, human_seat: this.human_seat, players: this.players,
        banterMemory: this.banter?.memory, spoken: this.banter ? [...this.banter.spoken] : undefined,
        chat: this.chat, events: this.events.slice(-150), seq: this.seq, game: this.game.toJSON(), touched: Date.now() };
    }
    static async fromJSON(o) {
      const s = new Session();
      Object.assign(s, { id: o.id, seed: o.seed, config: o.config, human_seat: o.human_seat, players: o.players, chat: o.chat || [], events: o.events, seq: o.seq });
      s.game = DuelGame.fromJSON(o.game);
      s.game.on_event = (k, d) => s._onEvent(k, d);
      await s._makeBots(o.banterMemory, o.spoken ?? s.chat.map(m => m.line).filter(Boolean));
      return s;
    }

    _onEvent(kind, data) {
      const g = this.game;
      this.seq++;
      const ev = { seq: this.seq, type: kind, ...data, snapshot: {
        active_player: g.active_player, dice: g.dice.slice(), saved: g.saved.slice(), pot: g.pot, has_bonus: g.has_bonus,
        scores: g.scores.slice(), entered: g.entered.slice(), trigger_player: g.trigger_player,
        final_turns_remaining: g.final_turns_remaining } };
      if (["roll", "bonus_reroll", "bonus_offer", "bust"].includes(kind)) ev.faces = g.available_indices.map((i) => g.dice[i]);
      if (kind === "keep") ev.faces = data.indices.map((i) => g.dice[i]);
      if (kind === "bust" || kind === "bank") {
        ev.turn = g.turns_completed + 1;
        this.banter?.observe(ev);
        const reply = kind === "bust" && this.banter?.bust(ev, this.chat);
        if (reply) ev.chat = Object.assign(this.say(reply.seat, ev.turn, reply.comment, reply.seat === ev.player), reply);
      }
      this.events.push(ev);
      if (this.events.length > MAX_LOG) this.events.splice(0, this.events.length - MAX_LOG);
    }
    eventsSince(seq) { return this.events.filter((e) => e.seq > seq); }

    legalSelections() {
      const g = this.game, m = g.actionMasks(), avail = g.available_counts, out = [];
      SELECTIONS.forEach((sel, i) => {
        if (!fits(sel, avail)) return;
        const canRoll = !!m[i * 2 + 1], canBank = !!m[i * 2];
        if (!canRoll && !canBank) return;
        out.push({ counts: sel.slice(), score: SEL_SCORE[i], dice: SEL_DICE[i], can_roll: canRoll, can_bank: canBank });
      });
      return out;
    }
    state(includeLog) {
      const g = this.game;
      const human = !g.terminal && this.players[g.active_player].is_human;
      const st = {
        id: this.id, seq: this.seq, config: this.config, target: TARGET_SCORE, entry_score: ENTRY_SCORE,
        num_players: g.num_players,
        players: this.players.map((pl) => ({ ...pl, score: g.scores[pl.seat], entered: g.entered[pl.seat] })),
        human_seat: this.human_seat, active_player: g.active_player, is_human_turn: human,
        dice: g.dice.slice(), saved: g.saved.slice(), available: g.available_indices, dice_remaining: g.dice_remaining,
        pot: g.pot, has_bonus: g.has_bonus, bonus_pending: g.bonus_pending, turns_completed: g.turns_completed,
        final_round: { active: g.trigger_player !== null, trigger_player: g.trigger_player, turns_remaining: g.final_turns_remaining },
        terminal: g.terminal, truncated: g.truncated, winners: g.winners.slice(),
        legal: human && !g.bonus_pending ? this.legalSelections() : [],
        can_chat: !!this.canChat(), hint_available: true,
      };
      if (g.terminal && this.hasTableTalk()) {
        st.last_words = this.chat.filter(m => m.winner);
        st.last_replies = this.chat.filter(m => m.replyTo != null);
      }
      if (includeLog) { st.log = this.events.slice(-120); st.chat = this.chat; }
      return st;
    }

    _describeAction(action, indices) {
      const g = this.game;
      if (g.bonus_pending) {
        return { action, bonus_choice: true, kept_indices: [], kept_faces: [], score: 0, roll: action === BONUS_ROLL_ACTION, hot_dice: false, pot_after: g.pot };
      }
      const [sel, roll] = decodeAction(action);
      const sc = scoreCounts(sel);
      return { action, kept_indices: indices, kept_faces: indices.map((i) => g.dice[i]), score: sc, roll,
        hot_dice: SEL_DICE[action >> 1] === g.dice_remaining, pot_after: g.pot + sc };
    }
    _moveSummary(action, prob) {
      if (this.game.bonus_pending) return { action, bonus_choice: true, faces: [], score: 0, roll: action === BONUS_ROLL_ACTION, win_prob: prob };
      const [sel, roll] = decodeAction(action);
      const faces = [];
      sel.forEach((c, f) => { for (let k = 0; k < c; k++) faces.push(f + 1); });
      return { action, faces, score: scoreCounts(sel), roll, win_prob: prob };
    }

    humanAction(indices, action) {
      const g = this.game;
      if (g.terminal) throw new ApiError("The game is over.", 409);
      if (!this.players[g.active_player].is_human) throw new ApiError("It's not your turn.", 409);
      if (action !== "roll" && action !== "bank") throw new ApiError("action must be 'roll' or 'bank'.");
      const before = this.seq;
      if (g.bonus_pending) {
        if (indices && indices.length) throw new ApiError("No dice can be kept: bank the pot or use the bonus reroll.");
        g.applyAction(action === "roll" ? BONUS_ROLL_ACTION : BONUS_BANK_ACTION);
        return { events: this.eventsSince(before), state: this.state() };
      }
      if (!Array.isArray(indices) || !indices.every(Number.isInteger)) throw new ApiError("indices must be a list of die positions (0-5).");
      if (new Set(indices).size !== indices.length) throw new ApiError("Each die can only be selected once.");
      const avail = new Set(g.available_indices);
      for (const i of indices) {
        if (i < 0 || i >= NUM_DICE) throw new ApiError(`Die position ${i} is out of range (0-5).`);
        if (!avail.has(i)) throw new ApiError("You can't select a die that is already set aside.");
      }
      const counts = countsFromValues(indices.map((i) => g.dice[i]));
      if (!SEL_INDEX.has(counts.join(","))) throw new ApiError(explainIllegal(counts));
      const roll = action === "roll";
      const act = encodeAction(counts, roll);
      if (!g.actionMasks()[act]) {
        const potAfter = g.pot + scoreCounts(counts);
        if (!roll && !g.entered[g.active_player]) {
          throw new ApiError(`You can't bank yet: you need ${fmtNum(ENTRY_SCORE)} points in a single turn to get on the board (this would bank ${fmtNum(potAfter)}). Keep rolling!`);
        }
        throw new ApiError("That move isn't legal right now.");
      }
      g.applyAction(act, indices);
      return { events: this.eventsSince(before), state: this.state() };
    }

    say(seat, turn, comment, bust = false) {
      const msg = { seat, turn, comment, bust };
      this.chat.push(msg);
      if (this.chat.length > MAX_LOG) this.chat.shift();
      return msg;
    }

    hasTableTalk() {
      return !!this.banter || (!!root.TioAI?.talkEnabled() && this.players.some(p => p.local_ai));
    }

    canChat() {
      return !this.game.terminal && this.hasTableTalk();
    }

    humanChat(seat, text) {
      if (!this.canChat()) throw new ApiError("Table talk is unavailable.", 409);
      const spectator = seat === null && !this.players.some(p => p.is_human);
      if (!spectator && !(Number.isInteger(seat) && this.players[seat]?.is_human)) {
        throw new ApiError("Choose a human player.");
      }
      if (typeof text !== "string" || !text.trim() || text.length > 160) throw new ApiError("Use 1–160 characters.");
      const msg = this.say(seat, this.game.turns_completed + 1, text.trim());
      msg.human = true;
      return msg;
    }

    lastWord(seat, text, human = false) {
      const g = this.game;
      if (!g.terminal || !this.hasTableTalk() || g.truncated || !g.winners.includes(seat) ||
          this.players[seat].is_human !== human || this.chat.some(m => m.winner && m.seat === seat)) {
        throw new ApiError("Only winners may post one closing line each.", 409);
      }
      if (typeof text !== "string" || !text.trim() || text.length > 160) throw new ApiError("Use 1–160 characters.");
      const msg = this.say(seat, g.turns_completed, text.trim());
      msg.winner = true;
      msg.human = human;
      return msg;
    }

    async answerWinner(winner) {
      const g = this.game;
      const candidates = this.players.filter(p => p.local_ai ? root.TioAI?.talkEnabled() : !p.is_human && this.banter);
      // A direct address takes priority. Otherwise prefer the highest-scoring
      // opponent who didn't already give a victory speech.
      const normalize = text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      const quote = " " + normalize(winner.comment) + " ";
      const addressed = p => {
        const name = normalize(p.name);
        return quote.includes(" " + name + " ") ? name.length : 0;
      };
      candidates.sort((a, b) => addressed(b) - addressed(a) ||
        Number(g.winners.includes(a.seat)) - Number(g.winners.includes(b.seat)) ||
        g.scores[b.seat] - g.scores[a.seat]);
      if (!candidates.length) return null;
      const { seat, local_ai } = candidates[0];
      let line;
      try {
        line = local_ai ? await this.bots[seat].celebrate(seat, this.players, g, this.chat, winner)
          : this.banter.answerWinner(g, seat, this.chat, winner);
      } catch { /* The winning message stands if the local model is unavailable. */ }
      if (!line || this.chat.slice(-10).some(m => m.comment === line)) {
        line = g.winners.includes(seat) ? "Glad we could share first place!" : "You earned it. Well played!";
      }
      const reply = this.say(seat, winner.turn, line);
      reply.replyTo = winner.seat;
      return reply;
    }

    async celebrate() {
      const g = this.game;
      if (!this.hasTableTalk() || g.truncated) return;
      for (const seat of g.winners) {
        const bot = this.bots[seat];
        if (!bot) continue;
        let line;
        try {
          line = this.banter?.closing(g, seat, this.chat)
            || await bot.celebrate?.(seat, this.players, g, this.chat);
        } catch { /* The result stands even if the model is offline. */ }
        if (!line || this.chat.slice(-10).some(m => m.comment === line)) {
          line = g.winners.length > 1 ? "Room for all of us at the top. Well played!" :
            "I’ll take the win. Who’s up for a rematch?";
        }
        this.lastWord(seat, line);
      }
    }

    async reactions(events) {
      for (const ev of events) {
        if (ev.type !== "bust") continue;
        const bot = this.bots[ev.player];
        if (!bot?.react) continue;
        try {
          const comment = await bot.react(ev, this.players, this.chat, this.events);
          if (comment) ev.chat = this.say(ev.player, ev.turn, comment, true);
        } catch { /* Optional speech cannot interrupt play. */ }
      }
    }

    async botStep() {
      const g = this.game;
      if (g.terminal) throw new ApiError("The game is over.", 409);
      const seat = g.active_player;
      if (this.players[seat].is_human) throw new ApiError("It's the human player's turn.", 409);
      const bot = this.bots[seat];
      let moves = [], action;
      let comment, failed = false;
      if (bot.decide) {
        // A smaller bank ends the same turn with fewer points. Keep the highest one.
        const choices = [];
        let bank;
        for (const a of g.legalActions()) {
          const kept = g.bonus_pending ? [] : g.selectionIndices(decodeAction(a)[0]);
          const move = this._describeAction(a, kept);
          if (move.roll) choices.push(move);
          else if (!bank || move.pot_after > bank.pot_after) bank = move;
        }
        if (bank) choices.push(bank);
        try {
          const answer = await bot.decide(g, this.players, choices, this.chat, this.events);
          action = choices[answer.move].action;
          comment = answer.comment;
        } catch {
          failed = true;
          action = RULES.balanced.chooseAction(g);
        }
      } else if (bot.evaluateMoves) {
        moves = bot.evaluateMoves(g);
        action = bot.chooseFrom(moves);
      } else {
        action = bot.chooseAction(g);
      }
      if (!g.actionMasks()[action]) action = RULES.balanced.chooseAction(g);
      const indices = g.bonus_pending ? [] : g.selectionIndices(decodeAction(action)[0]);
      const step = { seat, persona_id: this.players[seat].persona_id, ...this._describeAction(action, indices), thinking: null };
      if (comment) {
        step.comment = comment;
        step.chat = this.say(seat, g.turns_completed + 1, comment);
      }
      if (!this.players[seat].local_ai && this.banter) {
        const remark = this.banter.before(g, step, this.chat);
        if (remark) {
          step.comment = remark.comment;
          step.chat = Object.assign(this.say(seat, remark.turn, remark.comment), remark);
        }
      }
      if (failed) step.agent_error = true;
      if (moves.length) {
        const ranked = moves.slice().sort((a, b) => b[1] - a[1]);
        const chosen = moves.find((m) => m[0] === action);
        step.thinking = { win_prob: chosen ? chosen[1] : null, best_win_prob: ranked[0][1],
          alternatives: ranked.slice(0, 4).map(([a, p]) => this._moveSummary(a, p)), num_moves: moves.length };
      }
      const before = this.seq;
      g.applyAction(action, g.bonus_pending ? undefined : indices);
      return { step, events: this.eventsSince(before), state: this.state() };
    }

    async hint() {
      const g = this.game;
      if (g.terminal || !this.players[g.active_player].is_human) throw new ApiError("Hints are only available on your turn.", 409);
      if (!this.hint_bot) this.hint_bot = await createBot(HINT_PERSONA, 0);
      const moves = this.hint_bot.evaluateMoves(g);
      const ranked = moves.slice().sort((a, b) => b[1] - a[1]);
      const [best, bestP] = ranked[0];
      const indices = g.bonus_pending ? [] : g.selectionIndices(decodeAction(best)[0]);
      const p = personaById(HINT_PERSONA);
      return { hint: { persona_id: p.id, persona_name: p.name, ...this._describeAction(best, indices), win_prob: bestP,
        alternatives: ranked.slice(0, 4).map(([a, q]) => this._moveSummary(a, q)) } };
    }
  }

  // ------------------------------------------------------------------ persistence + API
  const sessions = new Map();
  function readSaved() {
    try { return JSON.parse(root.localStorage.getItem(STORAGE_KEY) || "{}") || {}; } catch { return {}; }
  }
  function persist(s) {
    try {
      const all = readSaved();
      all[s.id] = s.toJSON();
      const ids = Object.keys(all).sort((a, b) => (all[b].touched || 0) - (all[a].touched || 0));
      for (const id of ids.slice(MAX_SAVED)) delete all[id];
      root.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
    } catch { /* storage unavailable: the game just won't survive a restart */ }
  }
  async function getSession(id) {
    if (sessions.has(id)) return sessions.get(id);
    const saved = readSaved()[id];
    if (!saved) throw new ApiError("Game not found.", 404);
    const s = await Session.fromJSON(saved);
    sessions.set(id, s);
    return s;
  }

  // Serialise calls so a slow model load can't interleave two actions.
  let queue = Promise.resolve();
  function api(method, path, body) {
    const run = queue.then(() => dispatch(method, path, body || {}));
    queue = run.catch(() => {});
    return run.then((r) => JSON.parse(JSON.stringify(r)));
  }

  async function dispatch(method, path, body) {
    const parts = path.split("/").filter(Boolean);
    if (method === "GET" && parts.length === 1 && parts[0] === "personas") return { personas: personaDicts() };
    if (method === "POST" && parts.length === 1 && parts[0] === "games") {
      const opponents = body.opponents || [];
      if (!Array.isArray(opponents) || !opponents.every((o) => typeof o === "string")) throw new ApiError("opponents must be a list of persona ids.");
      let seed = body.seed;
      if (seed === "" || seed === null || seed === undefined) seed = null;
      else { seed = Number.parseInt(seed, 10); if (Number.isNaN(seed)) throw new ApiError("seed must be an integer."); }
      const name = String(body.name || "You").slice(0, 24);
      const s = await Session.create(opponents, body.human_seat === undefined ? "random" : body.human_seat, seed, name, body.human_names, body.banter);
      await s.reactions(s.events);
      sessions.set(s.id, s);
      persist(s);
      return s.state(true);
    }
    if (parts.length >= 2 && parts[0] === "games") {
      const s = await getSession(parts[1]);
      const sub = parts.slice(2).join("/");
      if (method === "DELETE" && !sub) {
        sessions.delete(s.id);
        const all = readSaved(); delete all[s.id];
        try { root.localStorage.setItem(STORAGE_KEY, JSON.stringify(all)); } catch { /* ignore */ }
        return { ok: true };
      }
      if (method === "GET" && !sub) return s.state(true);
      if (method === "POST" && sub === "chat-reply") {
        const {seat, comment, turn} = body;
        if (!s.canChat() || !PERSONAS.some(p => p.id === s.players[seat]?.persona_id) ||
            !Number.isInteger(seat) || typeof comment !== "string" || !comment.trim() || comment.length > 180 ||
            !Number.isInteger(turn) || turn < 1 || turn > s.game.turns_completed + 1 ||
            s.chat.slice(-10).some(m => m.comment === comment)) return {};
        const chat = Object.assign(s.say(seat, turn, comment), {generated:true, automatic:!!body.automatic, to:body.to});
        persist(s);
        return {chat};
      }
      if (method === "POST" && (sub === "chat" || sub === "last-word")) {
        const chat = sub === "last-word" ? s.lastWord(body.seat, body.comment, true) : s.humanChat(body.seat, body.comment);
        persist(s);
        if (!chat.winner) return { chat };
        const reply = await s.answerWinner(chat);
        if (reply) persist(s);
        return { chat, reply };
      }
      let out = null;
      if (method === "POST" && sub === "action") out = s.humanAction(body.indices || [], body.action || "");
      else if (method === "POST" && sub === "bot-step") out = await s.botStep();
      else if (method === "POST" && sub === "hint") return await s.hint();
      if (out) {
        if (!out.step?.agent_error) await s.reactions(out.events);
        if (s.game.terminal && s.hasTableTalk()) {
          await s.celebrate();
          out.state = s.state();
        }
        persist(s);
        return out;
      }
    }
    throw new ApiError("Not found", 404);
  }

  root.TioLocal = {
    api,
    setLoader(fn) { loader = fn; },
    preload() { return Promise.all([loadModel("value", "v31_champion"), loadModel("value", "v31_apprentice")]); },
    // exposed for tests
    _internal: { SELECTIONS, NUM_ACTIONS, DuelGame, ValueAgent, ThresholdPolicy, MaskedPPOBot, LegacyPPOBot, createBot, RULES, Rng },
  };
})(typeof window !== "undefined" ? window : globalThis);
