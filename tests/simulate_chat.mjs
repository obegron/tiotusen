// Run inside a separate preview tab with Qwen loaded. No scripted user prompts.
export async function simulateChat(seed = 6127) {
  if (!TioTalk.ready) throw Error("Load Qwen in the lobby first");
  const api = TioLocal.api;
  const start = await api("POST", "games", { opponents:["tio", "v32", "farmor", "gambler", "lasse"],
    human_names:[], seed, banter:"lively" });
  const path = "games/" + start.id;
  let next = 1, st = start, steps = 0, rejected = 0;
  const exchanges = [];
  while (!st.terminal && steps++ < 2500) {
    await api("POST", path + "/bot-step");
    st = await api("GET", path);
    if (st.terminal || st.turns_completed + 1 < next) continue;
    const first = st.chat.at(-1);
    if (!first || first.generated || first.turn < next) continue;
    const chain = [];
    const line = m => ({speaker:st.players[m.seat].name, text:m.comment});
    chain.push(line(first));
    for (let j = 0; j < 3; j++) {
      const ask = st.chat.at(-1);
      const bot = ask.seat === 0 ? 1 : ask.seat === 1 ? 0 : exchanges.length % 2;
      const messages = TioTalk.prompt(st, bot, ask, st.chat.slice(0,-1));
      const t = performance.now();
      const comment = await TioTalk.reply(messages, new AbortController().signal);
      const elapsed = Math.round(performance.now()-t);
      const { chat } = await api("POST", path + "/chat-reply", {seat:bot, comment, turn:st.turns_completed+1});
      if (!chat) { rejected++; break; }
      st.chat.push(chat);
      chain.push({...line(chat), elapsed});
    }
    exchanges.push({turn:first.turn, final:st.final_round.active, chain});
    next = st.turns_completed + 12;
  }
  return {seed, steps, turns:st.turns_completed, winners:st.winners, scores:st.players.map(p=>p.score),
    closing:st.last_words, rejected, exchanges};
}
