// Fold events as they arrive. A resumed game's log contains only its last 120 events.
(() => {
  function track(store, state, events) {
    const { id, players, terminal, winners, turns_completed: turns } = state;
    const book = store.get("records", { players: {}, finished: [], pending: [] });
    if (book.finished.includes(id)) return;
    const game = book.pending.find(g => g.id === id) || {
      id, seq: 0, seats: players.map(() => ({
        streak: 0, rolls: 0, bank: 0, busts: 0, bustRun: 0, beforeEntry: 0,
        entered: false, lost: 0, hot: 0, turns: 0,
      })),
    };
    for (const e of events) {
      if (e.seq <= game.seq) continue;
      if (e.seq !== game.seq + 1) game.incomplete = true;
      game.seq = e.seq;
      const s = game.seats[e.player];
      switch (e.type) {
        case "turn_start":
          s.turns++;
          s.streak = 0;
          break;
        case "keep":
          s.rolls = Math.max(s.rolls, ++s.streak);
          if (e.hot_dice) s.hot++;
          break;
        case "bonus_offer":
        case "bonus_reroll":
          s.streak = 0;
          break;
        case "bank":
          s.bank = Math.max(s.bank, e.amount);
          s.busts = 0;
          s.entered = true;
          break;
        case "bust":
          s.lost = Math.max(s.lost, e.lost);
          s.bustRun = Math.max(s.bustRun, ++s.busts);
          if (!s.entered) s.beforeEntry++;
          break;
      }
    }
    book.pending = book.pending.filter(g => g.id !== id);
    if (!terminal) {
      book.pending = [game, ...book.pending.slice(0, 9)];
    } else {
      book.finished.push(id);
      const top = Math.max(...players.map(p => p.score));
      const solo = players.filter(p => p.is_human).length === 1;
      for (const p of players) {
        if (p.is_human && !solo) continue;
        const key = p.is_human ? "you" : p.persona_id;
        const r = book.players[key] ||= { wins: 0, losses: 0, ties: 0 };
        const won = winners.includes(p.seat);
        if (!won) r.losses++;
        else if (winners.length > 1) r.ties++;
        else r.wins++;
        r.score = Math.max(r.score || 0, p.score);
        if (!won) r.margin = Math.max(r.margin || 0, top - p.score);
        if (!state.truncated) r.fastest = Math.min(r.fastest ?? Infinity, turns);
        // Older saves can have missing events. Keep only verifiable results.
        if (game.incomplete) continue;
        const s = game.seats[p.seat];
        for (const k of ["rolls", "bank", "bustRun", "lost", "hot"]) {
          r[k] = Math.max(r[k] || 0, s[k]);
        }
        if (s.entered) r.beforeEntry = Math.max(r.beforeEntry || 0, s.beforeEntry);
        if (won && !state.truncated) r.fastWin = Math.min(r.fastWin ?? Infinity, s.turns);
      }
    }
    store.set("records", book);
  }

  window.TioRecords = { track };
})();
