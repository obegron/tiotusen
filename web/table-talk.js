/* Optional on-device replies. Only chat messages cross the inference boundary. */
(() => {
  "use strict";
  const preview = globalThis.location?.origin === "http://127.0.0.1:18783";
  const runtime = preview ? location.origin + "/" : "https://cdn.jsdelivr.net/npm/@wllama/wllama@4.0.0/esm/";
  const model = preview ? location.origin + "/qwen.gguf" :
    "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf";
  const voices = {
    tio: "dry-witted champion", v32: "cheerful party host",
    marta: "whimsical professor who loves probability", sixten: "gruff old league champion",
    lillan: "curious apprentice with a daring streak", farmor: "warm but competitive grandmother",
    gambler: "reckless gambler with a big grin", lasse: "confident daredevil who loves racing"
  };
  let llm, loading, pending, wasmURL;
  let generation = Promise.resolve();
  let cpu = true;

  async function bounded(task, ms, signal) {
    signal.throwIfAborted();
    let timer, abort;
    try {
      return await Promise.race([task, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("GPU timed out")), ms);
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, {once:true});
      })]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  async function gpuAvailable(signal, gpu = globalThis.navigator?.gpu) {
    try {
      if (!gpu?.requestAdapter) return false;
      const adapter = await bounded(gpu.requestAdapter(), 4000, signal);
      const info = adapter?.info;
      return !!adapter && !adapter.isFallbackAdapter && !info?.isFallbackAdapter &&
        !/swiftshader|llvmpipe/i.test([info?.architecture, info?.description].join(" "));
    } catch {
      signal.throwIfAborted();
      return false;
    }
  }

  function options(cpuOnly) {
    // One reply at a time. Small prompt batches limit temporary allocations.
    return { n_ctx:1024, n_parallel:1, n_batch:128, n_ubatch:64, n_threads:4,
      ...(cpuOnly ? {n_gpu_layers:0} : {}) };
  }

  function diagnostic(error) {
    const message = String(error?.message || error || "Unknown error").replace(/\s+/g, " ").slice(0, 130);
    return (error?.name && error.name !== "Error" ? error.name + " · " : "") + message;
  }

  async function complete(engine, messages, signal, maxTokens) {
    signal.throwIfAborted();
    const result = await engine.createChatCompletion({messages, max_tokens:maxTokens, temperature:.35,
      stop:["\n"], abortSignal:signal});
    signal.throwIfAborted();
    const choice = result?.choices?.[0];
    if (typeof choice?.message?.content !== "string") throw Error("Qwen returned no message");
    return choice;
  }

  const words = s => new Set(s.toLowerCase().match(/[a-z]+/g) || []);

  function history(chat, players, bot, ask) {
    const topic = words(ask.comment);
    const personal = /\b(i|my|me|your|you|our)\b/i.test(ask.comment);
    const stop = words("a am an and are as at did do for from i in is it me my of on our that the this those to was what where which who with you your again now");
    const groups = [];
    for (const msg of chat.slice(-12)) {
      if (msg.seat === bot && groups.at(-1)?.at(-1)?.seat !== bot && groups.length) groups.at(-1).push(msg);
      else groups.push([msg]);
    }
    const skip = new Set(), ranked = [];
    for (let i = groups.length - 1; i >= 0; --i) {
      const pair = groups[i], first = pair[0];
      if (pair.length === 2 && skip.delete(bot)) pair.pop();
      if (skip.delete(first.seat)) continue;
      if (/\b(actually|instead|change of plan|correction)\b/i.test(first.comment)) skip.add(first.seat);
      const direct = first.seat === ask.seat || first.seat === bot;
      const named = topic.has(players[first.seat]?.name.toLowerCase());
      const overlap = [...words(pair.map(m => m.comment).join(" "))].filter(w => topic.has(w) && !stop.has(w)).length;
      if (named || (personal ? direct : overlap || direct)) {
        ranked.push({ i, pair, score: 3 * named + 2 * overlap + direct });
      }
    }
    let left = 4;
    return ranked.sort((a,b) => b.score - a.score).filter(({pair}) => {
      if (pair.length > left) return false;
      left -= pair.length;
      return true;
    }).sort((a,b) => a.i - b.i).flatMap(g => g.pair);
  }

  function prompt(state, bot, ask, chat) {
    const p = state.players, who = seat => p[seat]?.name || "Spectator";
    const clean = s => s.replace(/[\r\n]+|<\|.*?\|>/g, " ").trim();
    const user = m => ({role:"user", content:clean(who(m.seat)) + ": " + clean(m.comment)});
    const scene = state.final_round.active ? "The final round is underway." : "The game is in progress.";
    const context = ask.human ? chat : chat.filter(m => m.turn >= ask.turn - 1);
    return [{ role:"system", content:`You are ${clean(who(bot))}, a ${voices[p[bot].persona_id]} playing dice with friends. You are a player at the table. ${scene} Answer ${clean(who(ask.seat))} from the chat history. Keep track of who said what. Use the latest correction. If unsure, say so. One original playful sentence, optional emoji. Avoid scores and predictions.` },
      ...history(context, p, bot, ask).map(m => m.seat === bot ? {role:"assistant", content:clean(m.comment)} : user(m)), user(ask)];
  }

  function namedPlayer(players, comment) {
    const normalize = s => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const text = " " + normalize(comment).replace(/[^a-z0-9]+/g, " ") + " ";
    // Prefer "Siv 2" to "Siv" when the same persona sits twice.
    return players.slice().sort((a,b) => b.name.length - a.name.length)
      .find(p => text.includes(" " + normalize(p.name) + " "));
  }

  function rotate(bots, last) {
    return bots[(bots.findIndex(p => p.seat === last) + 1) % bots.length];
  }

  function choose(state, ask, chat) {
    const bots = state.players.filter(p => voices[p.persona_id] && p.seat !== ask.seat);
    if (!bots.length) return;
    const named = namedPlayer(bots, ask.comment);
    if (named) return named;
    const last = chat.findLast(m => m.generated && !m.automatic && (m.to === undefined || m.to === ask.seat));
    if (last && /^(why|how come|really|and |what about|tell me more|go on)|\b(again|remember|nickname|you said|did i|did you|my name)\b/i.test(ask.comment)) {
      return bots.find(p => p.seat === last.seat);
    }
    return rotate(bots, last?.seat ?? chat.findLast(m => m.generated)?.seat);
  }

  // Respond to a particular speaker, including a named rival when present.
  function reaction(state, line) {
    const addressed = namedPlayer(state.players, line.comment);
    const others = state.players.filter(p => voices[p.persona_id] && p.seat !== line.seat &&
      (!addressed || p === addressed));
    if (!others.length) return;
    const chat = state.chat;
    const bot = rotate(others, chat.findLast(m => m.automatic)?.seat);
    const index = chat.findLastIndex(m => m.seat === line.seat && m.comment === line.comment);
    const messages = prompt(state, bot.seat, line, index < 0 ? chat : chat.slice(0, index));
    return {bot, turn:line.turn, messages};
  }

  function automatic(state, events = [], remark, opening = false) {
    if (!state.can_chat || state.terminal || !["normal","lively"].includes(state.config.banter)) return;
    const chat = state.chat;
    const bots = state.players.filter(p => voices[p.persona_id]);
    if (!bots.length) return;
    const event = events.findLast(e => e.type === "bank" || e.type === "bust");
    const play = event || events.find(e => e.type === "keep" && e.hot_dice);
    const line = event?.chat || remark;
    const turn = play?.turn ?? line?.turn ?? state.turns_completed + 1;
    const last = chat.findLast(m => m.generated || m.human);
    const lively = state.config.banter === "lively";
    if (last && turn - last.turn < (lively ? 2 : 4)) return;
    if (line && !line.generated && !line.human && (!play || event?.chat)) {
      const answer = reaction(state, line);
      if (answer) return answer;
    }
    if (!play && !(opening && !chat.length && !state.turns_completed)) return;
    const owner = bots.find(p => p.seat === play?.player);
    const bot = owner || rotate(bots, chat.findLast(m => m.automatic)?.seat);
    const actor = play && (owner ? "You" : state.players[play.player].name);
    const situation = !play ? "The game is starting. Greet your friends with a joke about luck." :
      play.type === "bust" ? actor + " just busted and lost the points from that turn. React with gentle humor." :
      play.type === "bank" ? actor + " just banked safely. " + (owner ? "Defend your choice to stop." : "Tease the cautious play.") :
      actor + " just scored with every die and can roll them all again. React to that luck.";
    const scene = state.final_round.active ? "The final round is underway." : "Nobody has won yet.";
    return {bot, turn, followUp:lively && !!owner && bots.length > 1, messages:[
      {role:"system", content:`You are ${bot.name}, a ${voices[bot.persona_id]} playing dice with friends. ${scene} Write one short playful line in your own voice. No names as labels, scores or predictions. Optional emoji.`},
      {role:"user", content:situation}
    ]};
  }

  async function asset(path, hash, signal) {
    const res = await fetch(runtime + path, { integrity:"sha256-" + hash, signal });
    if (!res.ok) throw Error("Runtime unavailable");
    return URL.createObjectURL(await res.blob());
  }

  async function startEngine(Wllama, weights, tryGPU, signal, status) {
    // The pinned runtime can silently choose CPU even when an adapter exists.
    let offloaded = false;
    const logger = {};
    for (const level of ["debug","log","warn","error"]) {
      logger[level] = (...args) => {
        if (args.some(arg => typeof arg === "string" && /offloaded [1-9]\d*\/\d+ layers to GPU/i.test(arg))) {
          offloaded = true;
        }
        console[level](...args);
      };
    }
    const engine = new Wllama({default:wasmURL}, {logger});
    try {
      status(tryGPU ? "Starting Qwen with WebGPU…" : "Starting Qwen on CPU…");
      const init = engine.loadModel(weights, options(!tryGPU));
      if (tryGPU) await bounded(init, 60000, signal);
      else await init;
      signal.throwIfAborted();
      const gpu = tryGPU && offloaded;
      status("Testing a " + (gpu ? "GPU" : "CPU") + " reply…");
      const test = complete(engine, [{role:"user", content:"Reply with just the word Hello."}], signal, 4);
      const check = tryGPU ? await bounded(test, 30000, signal) : await test;
      if (!check.message.content.trim()) throw Error("Empty test reply");
      return {engine, gpu};
    } catch (e) {
      await engine.exit().catch(err => console.warn("Qwen shutdown", err));
      throw e;
    }
  }

  async function boot(Wllama, weights, tryGPU, signal, status) {
    if (tryGPU) {
      try { return await startEngine(Wllama, weights, true, signal, status); }
      catch (e) {
        signal.throwIfAborted();
        console.warn("WebGPU startup failed, retrying on CPU", e);
      }
    }
    signal.throwIfAborted();
    return startEngine(Wllama, weights, false, signal, status);
  }

  async function load(signal, status, forceCPU) {
    const js = await asset("index.js", "Biw/uqJm3qPumRxpnBdsIc8i5xmbDKxkgRgrhwj8cDs=", signal);
    try {
      const { Wllama } = await import(js);
      wasmURL = await asset("wasm/wllama.wasm", "sBJDahAe3oyHfy0mZEwxgUKdT7jaT9kMNWEQ2Gv9dKY=", signal);
      // Resolve the cached model once, outside the backend retry loop.
      const manager = new Wllama({default:wasmURL}).modelManager;
      const weights = await manager.getModelOrDownload({url:model}, {signal,
        progressCallback: ({loaded,total}) => {
          status(loaded >= total && total ? "Preparing Qwen…" : "Loading Qwen · " + Math.floor(loaded / 1e6) + " MB");
        }});
      status("Checking WebGPU…");
      const tryGPU = !forceCPU && !!WebAssembly.Suspending && await gpuAvailable(signal);
      const result = await boot(Wllama, weights, tryGPU, signal, status);
      cpu = !result.gpu;
      llm = result.engine;
    } catch (e) {
      if (wasmURL) URL.revokeObjectURL(wasmURL);
      throw e;
    } finally { URL.revokeObjectURL(js); }
  }

  function cleanReply(text, messages) {
    const line = text.trim().split("\n")[0].replace(/^(?:Tio|Siv|Märta|Sixten|Lillan|Farmor|Gunnar|Lasse)(?: \d+)?:\s*/i, "");
    if (!line || line.length > 180 || /\d[\d,. ]*points?\b/i.test(line) || /\bI(?:['’]m| am) (?:just )?(?:a |the |an )?(?:game|dice|AI|language model|chatbot)\b/i.test(line)) return null;
    const tokens = words(line);
    for (const msg of messages.slice(1)) {
      const earlier = words(msg.content.replace(/^[^:]{1,24}: /, ""));
      const same = [...tokens].filter(w => earlier.has(w)).length;
      if (same >= 5 && same >= .8 * Math.max(tokens.size, earlier.size)) return null;
    }
    return line;
  }

  function reply(messages, signal) {
    // A new human message can arrive while a previous turn is still decoding.
    const engine = llm;
    const task = generation.then(async () => {
      const choice = await complete(engine, messages, signal, 36);
      return choice.finish_reason === "length" ? null : cleanReply(choice.message.content, messages);
    });
    generation = task.catch(() => {});
    return task;
  }

  function cancel() { pending?.abort(); }

  async function resetAfterFailure(error) {
    const old = llm;
    llm = null;
    const button = document.querySelector("#qwen-load");
    button.disabled = true;
    const panel = document.querySelector("#qwen");
    document.querySelector("#chat-panel h2").textContent = "Table talk";
    document.querySelector("#chat-panel h2").after(panel);
    panel.open = true;
    document.querySelector("#qwen-info").textContent =
      "Reply failed (" + (cpu ? "CPU" : "GPU") + ") · " + diagnostic(error);
    document.querySelector("#qwen-cpu").checked = true;
    document.querySelector("#qwen-cpu").disabled = false;
    try { await old?.exit(); }
    catch (e) { console.warn("Qwen shutdown", e); }
    finally {
      URL.revokeObjectURL(wasmURL);
      button.textContent = "Retry Qwen on CPU";
      button.disabled = false;
    }
  }

  function setup(onReady) {
    const button = document.querySelector("#qwen-load"), label = document.querySelector("#qwen-info");
    const status = text => label.textContent = text;
    const forceCPU = document.querySelector("#qwen-cpu");
    forceCPU.onchange = () => start();
    const start = () => {
      button.disabled = false;
      forceCPU.disabled = false;
      button.textContent = preview ? "Load local Qwen" : "Load Qwen · 1.12 GB";
    };
    start();
    if (preview) status("Use the model on this computer for the built-in bots. Keep bot banter on.");
    button.onclick = async () => {
      if (loading) { loading.abort(); button.disabled = true; status("Cancelling…"); return; }
      if (llm) {
        cancel();
        const old = llm;
        llm = null;
        button.disabled = true;
        await old.exit();
        URL.revokeObjectURL(wasmURL);
        if (document.querySelector("#table").contains(button)) document.querySelector("#chat-panel h2").textContent = "Table talk";
        status("Qwen is off. Cached files stay in browser storage.");
        start();
        return;
      }
      loading = new AbortController();
      forceCPU.disabled = true;
      status("Preparing local chat…");
      button.textContent = "Cancel";
      try {
        await load(loading.signal, status, forceCPU.checked);
        status("Ready" + (cpu ? " (CPU)" : " (GPU)") + " · Built-in bots will chat on their own. Choose Lively for more.");
        button.textContent = "Turn off Qwen";
        if (document.querySelector("#table").contains(button)) document.querySelector("#qwen").open = false;
        onReady?.();
        if (document.querySelector("#banter").value === "off") document.querySelector("#banter").value = "normal";
      } catch (e) {
        if (!loading.signal.aborted) console.warn("Qwen unavailable", e);
        status(loading.signal.aborted ? "Cancelled." : "Couldn’t start Qwen (" + (forceCPU.checked ? "CPU" : "auto") + ") · " + diagnostic(e));
        start();
        if (!loading.signal.aborted) {
          forceCPU.checked = true;
          button.textContent = "Retry Qwen on CPU";
        }
      } finally { loading = null; }
    };
  }
  globalThis.TioTalk = {setup, options, complete, gpuAvailable, boot, diagnostic, resetAfterFailure, choose, history, prompt, automatic, reaction, reply, cleanReply, cancel,
    get ready() { return !!llm; },
    get backend() { return llm ? (cpu ? "CPU" : "GPU") : ""; },
    begin() { cancel(); pending = new AbortController(); return pending.signal; }};
})();
