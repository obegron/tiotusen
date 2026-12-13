/* Table talk observes completed turns and chosen moves. It never uses the dice RNG. */
((root) => {
  "use strict";
  class Banter {
    constructor(lines, players, mode, seed, memory) {
      this.lines = lines;
      this.players = players;
      this.mode = mode;
      this.seed = seed;
      this.memory = memory || players.map(() => ({ run: 0, rival: null, passed: 0, lost: 0 }));
    }

    // Only the same player's next result resets their streak. Remember the
    // latest opponent to pass them until they catch up or three rounds pass.
    observe(e) {
      const me = e.player, own = this.memory[me];
      if (e.type === "bust") {
        own.run = Math.min(0, own.run) - 1;
        own.lost = e.lost;
      } else {
        own.run = Math.max(0, own.run) + 1;
        own.lost = 0;
        const scores = e.snapshot.scores;
        scores.forEach((score, i) => {
          if (e.score - e.amount < score && score < e.score) {
            this.memory[i].rival = me;
            this.memory[i].passed = e.turn;
          }
        });
        if (own.rival !== null && e.score >= scores[own.rival]) own.rival = null;
      }
    }

    mood(g, seat) {
      const m = this.memory[seat], best = Math.max(...g.scores);
      if (g.trigger_player !== null) return "Last chance";
      if (m.run <= -2 || m.lost >= 1000) return "Rattled";
      if (m.rival !== null && g.turns_completed - m.passed < 3 * g.num_players) return "After " + this.players[m.rival].name;
      if (m.run >= 3) return "On a streak";
      if (best && g.scores[seat] === best && g.scores.filter(s => s === best).length === 1) return "Defending the lead";
      if (best - g.scores[seat] >= 2000) return "Chasing";
      return "Settled";
    }

    // Stateless variety survives reloads. A fixed game seed also reproduces speech.
    draw(turn, seat, tag) {
      let x = 2166136261;
      for (const c of [this.seed, turn, seat, tag].join("/")) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
      x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
      return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
    }

    line(seat, turn, topic, chat, target = null, mood = "") {
      const id = this.players[seat].persona_id;
      const voice = this.lines[id];
      if (!voice) return null;
      const pool = voice[topic] || this.lines.common[topic];
      const used = new Set(chat.slice(-24).map(m => m.line));
      const fresh = pool.filter(t => !used.has(t));
      if (!fresh.length && !["win", "tie"].includes(topic)) return null;
      const choices = fresh.length ? fresh : pool;
      const line = choices[Math.floor(this.draw(turn, seat, topic) * choices.length)];
      const name = target === null ? "" : this.players[target].name;
      const address = name && name !== "You" ? name + "! " : "";
      const m = this.memory[seat];
      const comment = address + line.replace("{lost}", m.lost).replace("{count}", Math.abs(m.run));
      return { seat, turn, topic, mood, line, comment, target };
    }

    before(g, step, chat) {
      const { seat, roll, pot_after: pot } = step;
      const voice = this.lines[this.players[seat].persona_id];
      if (!voice) return null;
      const turn = g.turns_completed + 1, mood = this.mood(g, seat), m = this.memory[seat];
      const last = chat[chat.length - 1];
      const say = (topic, target) => this.line(seat, turn, topic, chat, target, mood);
      const often = (tag, chance) => this.mode === "lively" || this.draw(turn, seat, tag) < chance;
      if (last?.human && turn - last.turn <= 1) {
        const text = last.comment.toLowerCase();
        if (/\b(hi|hello|hey|hej|howdy)\b/.test(text)) return say("hello", last.seat);
        if (/\b(nice|thanks|congrats|wow|bravo|well played|good game|gg)\b/.test(text)) return say("thanks", last.seat);
        if (/\b(beat|dare|bet|bring it|chicken|scared|challenge|catch me|prove|win)\b/.test(text)) return say("reply", last.seat);
      }
      if (chat.slice(-5).some(c => c.seat === seat && c.turn === turn)) return null;
      const score = g.scores[seat], high = Math.max(...g.scores);
      if (g.trigger_player !== null) {
        if (roll && score + pot < high && often("final", .65)) return say("final");
        return null;
      }
      if (!last && turn <= g.num_players) return say("hello");
      if (!roll) {
        if (score + pot >= 10000) return say("trigger");
        if (high > 0 && score < high && score + pot > high && often("lead", .75)) return say("lead", g.scores.indexOf(high));
        if (!score && often("entry", .45)) return say("entry");
        if (pot >= 1000 && often("bank", .6)) return say("bank");
      }
      if (roll && step.hot_dice && often("hot", .8)) return say("hot");
      if (roll && mood !== "Rattled" && !g.has_bonus && pot >= 500 && often("risk", .7)) return say("boast");
      if (mood.startsWith("After ") && turn - m.passed <= g.num_players && often("passed", .65)) return say("passed", m.rival);
      if (mood === "Rattled" && often("rattled", .32)) {
        if (m.lost >= 1000) return say("loss") || say("rattled");
        return say("rattled") || say("slump");
      }
      if (mood === "On a streak" && often("streak", .3)) return say("streak") || say("run");
      if (mood === "Defending the lead" && often("defend", .11)) return say("defend");
      if (mood === "Chasing" && often("chase", .12)) return say("chase", g.scores.indexOf(high));
      return null;
    }

    bust(e, chat) {
      const { player: seat, turn, lost } = e;
      const voice = this.lines[this.players[seat].persona_id];
      if (!voice && !this.players[seat].is_human) return null;
      const boast = chat.slice(-5).some(c => c.seat === seat && c.turn === turn && c.topic === "boast");
      if (boast || (lost >= 1000 && this.players[seat].is_human)) {
        for (let k = 1; k < this.players.length; k++) {
          const rival = (seat + k) % this.players.length;
          if (!this.lines[this.players[rival].persona_id]) continue;
          return this.line(rival, turn, boast ? "tease" : "sympathy", chat, seat, "Sidelines");
        }
      }
      if (voice && lost >= 500 && (boast || this.mode === "lively" || this.draw(turn, seat, "ouch") < .55)) {
        return this.line(seat, turn, "bust", chat, null, "Rattled");
      }
      return null;
    }
  }
  root.TioBanter = Banter;
})(globalThis);
