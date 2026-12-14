/* TioTusen browser client. Vanilla JS, no build step. */
(() => {
  "use strict";

  // ------------------------------------------------------------------ utils
  const $ = (sel) => document.querySelector(sel);
  const el = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") node.className = v;
      else if (k === "style" && typeof v === "object") {
        for (const [name, value] of Object.entries(v)) {
          if (name.startsWith("--")) node.style.setProperty(name, value);
          else node.style[name] = value;
        }
      }
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else if (k === "html") node.innerHTML = v;
      else node.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat()) {
      if (c === null || c === undefined || c === false) continue;
      node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return node;
  };
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const pct = (p) => `${(p * 100).toFixed(p >= 0.995 || p <= 0.005 ? 1 : 0)}%`;
  const sleep = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  const store = {
    get(k, d) { try { const v = localStorage.getItem("tiotusen." + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("tiotusen." + k, JSON.stringify(v)); } catch { /* ignore */ } },
    del(k) { try { localStorage.removeItem("tiotusen." + k); } catch { /* ignore */ } },
  };

  const api = window.TioLocal.api;

  // ------------------------------------------------------------- scoring (mirror of core.py)
  function scoreCounts(c) {
    const total = c.reduce((a, b) => a + b, 0);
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
  function explainIllegal(c) {
    const total = c.reduce((a, b) => a + b, 0);
    if (!total) return "";
    const s = scoreCounts(c);
    if (!s) return "Those dice don't score. Only 1s, 6s, three of a kind or a 1–6 straight score.";
    const dead = [];
    c.forEach((n, i) => {
      if (!n) return;
      const r = c.slice(); r[i]--;
      if (scoreCounts(r) >= s) dead.push(i + 1);
    });
    if (dead.length) return `Every kept die must score — drop the ${dead.map((f) => f + "s").join(", ")} (or make three of a kind).`;
    return "That isn't a legal keep.";
  }

  // ---------------------------------------------------------------- dice
  const PIPS = { 1: [5], 2: [3, 7], 3: [3, 5, 7], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };
  function dieEl(face, cls = "", action = null) {
    const attrs = action || { role: "img", "aria-label": `die showing ${face}` };
    const d = el(action ? "button" : "div", { class: "die " + cls, "data-face": face, ...attrs });
    for (const p of PIPS[face] || []) {
      const row = Math.ceil(p / 3), col = ((p - 1) % 3) + 1;
      d.append(el("span", { class: "pip", style: { gridArea: `${row} / ${col}` } }));
    }
    return d;
  }
  const miniDice = (faces) => faces.map((f) => dieEl(f, "mini"));

  // ---------------------------------------------------------------- settings
  const SPEEDS = { slow: 1.6, normal: 1, fast: 0.45, instant: 0 };
  const settings = {
    speed: store.get("speed", "normal"),
    think: store.get("think", false),
    hints: store.get("hints", false),
  };
  const botFactor = () => SPEEDS[settings.speed] ?? 1;
  // The human's own busts and rolls are always shown, even in instant mode.
  const humanFactor = () => (botFactor() === 0 ? 0.5 : Math.min(botFactor(), 1));

  // ---------------------------------------------------------------- app state
  let personas = [];
  let lobbySelection = [];  // fresh table every visit
  store.del("opponents");  // forget lists saved by older versions
  let S = null; // authoritative state from server
  let selected = new Set();
  let busy = false;
  let hint = null;
  let botLoopToken = 0;
  let lastLogSeq = 0;

  const player = (seat) => (S ? S.players[seat] : null);

  // ================================================================ LOBBY
  function approveCloud(opponents) {
    const remote = personas.filter(p => opponents.includes(p.id) && p.provider === "openrouter");
    if (!remote.length) return true;
    const chat = window.TioAI.talkEnabled() ? " Recent table chat and victory speeches will also be shared." : "";
    return confirm("Use OpenRouter for " + remote.map(p => p.name + " (" + p.model + ")").join(", ") +
      "? Names, scores, dice, legal moves, recent results and personality go to OpenRouter and its model providers." +
      chat + " Every decision uses a free request.");
  }

  async function loadPersonas() {
    try {
      const data = await api("GET", "personas");
      personas = data.personas;
      personas.sort((a, b) => Number(b.kind === "llm") - Number(a.kind === "llm"));
    } catch (e) {
      $("#persona-grid").textContent = "Could not load personas: " + e.message;
      return;
    }
    const known = new Set(personas.map((p) => p.id));
    lobbySelection = lobbySelection.filter((id) => known.has(id));
    renderLobby();
  }

  function avatarImg(url, cls = "avatar", accent) {
    const img = el("img", { class: cls, src: url, alt: "", style: accent ? { "--accent": accent } : undefined });
    img.addEventListener("error", () => { if (!img.src.endsWith("default.svg")) img.src = "avatars/default.svg"; }, { once: false });
    return img;
  }

  function stars(n) {
    const s = el("span", { class: "stars", title: `Strength ${n}/5` });
    for (let i = 1; i <= 5; i++) s.append(el("span", { class: i <= n ? "" : "off" }, "★"));
    return s;
  }

  const humanNames = () => Array.from($("#human-names").querySelectorAll("input"),
    input => input.value.trim() || input.placeholder);

  function setupHumans() {
    const count = Number($("#human-count").value);
    const previous = Array.from($("#human-names").querySelectorAll("input"), input => input.value);
    $("#human-names").replaceChildren(...Array.from({ length: count }, (_, i) => {
      const label = count === 1 ? "Your name" : `Player ${i + 1}`;
      const input = el("input", { id: i ? `player-name-${i + 1}` : "player-name", maxlength: 24,
        placeholder: count === 1 ? "You" : label, oninput: renderLobby });
      input.value = previous[i] ?? (i ? "" : store.get("name", ""));
      return el("label", { class: "field" }, el("span", {}, label), input);
    }));
    $("#seat-field").hidden = !count;
    $("#lobby-error").textContent = "";
    renderLobby();
  }

  function renderLobby() {
    const grid = $("#persona-grid");
    grid.replaceChildren();
    for (const p of personas) {
      const count = lobbySelection.filter((x) => x === p.id).length;
      const card = el("div", {
        class: "persona" + (count ? " selected" : ""),
        style: { "--accent": p.accent || "#6b7a8f" },
        tabindex: 0,
        title: count ? "Click to add another, − to remove" : "Click to invite",
        onclick: () => addOpponent(p.id),
        onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); addOpponent(p.id); } },
      },
        el("span", { class: "count", "aria-hidden": true }, count ? (count > 1 ? `×${count}` : "✓") : "+"),
        count ? el("button", { class: "remove", title: `Remove ${p.name}`, onclick: (e) => { e.stopPropagation(); removeOpponent(p.id); } }, "−") : null,
        el("div", { class: "persona-head" },
          avatarImg(p.avatar_url),
          el("div", {},
            el("div", { class: "persona-name" }, p.name),
            el("div", { class: "persona-title" }, p.title),
            p.kind === "llm" ? el("span", { class: "tag" }, p.style) : stars(p.strength || 0))),
        el("p", { class: "persona-blurb" }, p.blurb),
        el("div", { class: "persona-meta" },
          p.style && p.kind !== "llm" ? el("span", { class: "tag" }, p.style) : null,
          p.can_think ? el("span", { class: "tag think", title: "Can show its win-chance estimates" }, "thinks out loud") : null),
        el("div", { class: "persona-meta" }, p.model));
      grid.append(card);
    }
    const n = lobbySelection.length;
    const names = humanNames();
    const total = n + names.length;
    $("#opp-count").textContent = `· ${n} of ${6 - names.length} picked`;
    const preview = $("#table-preview");
    preview.classList.toggle("empty", !total);
    preview.replaceChildren(
      ...names.map(name => el("span", { class: "seat-chip" }, avatarImg("avatars/human.svg", ""), name)),
      ...lobbySelection.map((id, i) => {
        const p = personas.find((x) => x.id === id);
        return el("span", { class: "seat-chip removable", title: `Remove ${p.name}` },
          avatarImg(p.avatar_url, ""), p.name,
          el("button", { class: "chip-x", title: `Remove ${p.name}`, "aria-label": `Remove ${p.name}`,
            onclick: () => removeSeat(i) }, "×"));
      }),
      ...(n ? [el("button", { class: "clear-seats", onclick: clearOpponents }, "Clear bots")] : []));
    const btn = $("#start-btn");
    btn.disabled = total < 2 || total > 6;
    btn.textContent = total < 2 ? "Choose at least 2 players" : total > 6 ? "Remove bots to fit 6 seats"
      : `${names.length ? "Start" : "Watch"} game · ${total} players`;
  }
  function addOpponent(id) {
    if (lobbySelection.length + humanNames().length >= 6) { $("#lobby-error").textContent = "The table seats 6 players."; return; }
    $("#lobby-error").textContent = "";
    lobbySelection.push(id);
    renderLobby();
  }
  function removeSeat(i) {
    lobbySelection.splice(i, 1);
    $("#lobby-error").textContent = "";
    renderLobby();
  }
  function clearOpponents() {
    lobbySelection = [];
    $("#lobby-error").textContent = "";
    renderLobby();
  }
  function removeOpponent(id) {
    const i = lobbySelection.lastIndexOf(id);
    if (i >= 0) lobbySelection.splice(i, 1);
    $("#lobby-error").textContent = "";
    renderLobby();
  }

  async function startGame(config) {
    if (!approveCloud(config.opponents)) return;
    const btn = $("#start-btn");
    btn.disabled = true;
    btn.textContent = "Shuffling seats…";
    try {
      const st = await api("POST", "games", config);
      store.set("lastConfig", config);
      enterGame(st);
    } catch (e) {
      $("#lobby-error").textContent = e.message;
      renderLobby();
    }
  }

  function lobbyConfig() {
    const seedRaw = $("#seed").value.trim();
    const human_names = humanNames();
    if (human_names.length === 1) store.set("name", $("#player-name").value.trim());
    store.set("seat", $("#seat").value);
    const banter = $("#banter").value;
    store.set("banter", banter);
    return { banter, opponents: lobbySelection.slice(), human_seat: $("#seat").value, seed: seedRaw === "" ? null : Number(seedRaw), human_names };
  }

  function showLobby() {
    botLoopToken++;
    window.TioAI?.cancel();
    window.TioTalk?.cancel();
    busy = false;
    S = null;
    store.del("game");
    try { history.replaceState(null, "", location.pathname); } catch { /* ignore */ }
    $("#gameover").hidden = true;
    $("#table").hidden = true;
    if (window.TioTalk) $("#ai-open").before($("#qwen"));
    $("#lobby").hidden = false;
    $("#stats-btn").hidden = false;
    $("#leave-btn").hidden = true;
    window.scrollTo(0, 0);
    renderLobby();
  }

  // ================================================================ TABLE
  function enterGame(st) {
    window.TioTalk?.cancel();
    S = st;
    window.TioRecords.track(store, st, st.log || []);
    store.set("game", st.id);
    try { history.replaceState(null, "", "#" + st.id); } catch { /* ignore */ }
    selected.clear();
    hint = null;
    $("#options-btn").setAttribute("aria-expanded", "false");
    $("#lobby").hidden = true;
    $("#table").hidden = false;
    $("#stats-btn").hidden = true;
    $("#leave-btn").hidden = false;
    $("#gameover").hidden = true;
    clearBubbles();
    const localAI = st.players.some(p => p.local_ai);
    $("#chat-panel").hidden = !localAI && !st.can_chat && !st.chat?.length && !st.last_words;
    const remote = st.players.some(p => p.provider === "openrouter");
    $("#chat-form").classList.toggle("cloud-chat", remote);
    $("#chat-form .muted").textContent = remote ? "Messages may be sent to OpenRouter and its providers."
      : localAI ? "Saved in this browser and shared with local AI."
      : window.TioTalk?.ready ? "Local Qwen · Name a bot or let them take turns."
      : "Offline replies · Try saying hello or daring a bot.";
    $("#chat-panel h2").textContent = window.TioTalk?.ready ? "Table talk · " + window.TioTalk.backend : localAI && store.get("localAI", {}).talk === false ? "AI players" : "Table talk";
    if (st.can_chat && window.TioTalk && !window.TioTalk.ready && st.config.banter !== "off") {
      $("#chat-panel h2").after($("#qwen"));
    }
    setupChat(st);
    $("#chat").replaceChildren();
    $("#chat-status").textContent = "";
    for (const msg of st.chat || []) appendChat(msg);
    $("#log").replaceChildren();
    lastLogSeq = 0;
    window.scrollTo(0, 0);
    buildPlayers();
    for (const ev of st.log || []) appendLog(ev);
    renderAll();
    if (st.is_human_turn) autoChat([], null, true);
    runBots();
  }

  const tableFromState = (st) => ({
    active_player: st.active_player, dice: st.dice, saved: st.saved, pot: st.pot, has_bonus: st.has_bonus,
    scores: st.players.map((p) => p.score), entered: st.players.map((p) => p.entered),
    trigger_player: st.final_round.trigger_player, final_turns_remaining: st.final_round.turns_remaining,
  });

  function crown() {
    return el("span", { class: "crown", role: "img", title: "Leader", "aria-label": "Leader" });
  }

  function buildPlayers() {
    const wrap = $("#players");
    wrap.style.setProperty("--columns", [2, 4].includes(S.players.length) ? 2 : 3);
    wrap.replaceChildren();
    for (const p of S.players) {
      const node = el("div", { class: "player", id: `p-${p.seat}`, style: { "--accent": p.accent } },
        el("div", { class: "player-head" },
          avatarImg(p.avatar_url),
          el("div", { style: { minWidth: 0 } },
            el("div", { class: "name-row" },
              el("span", { class: "player-name", title: p.name }, p.name), crown()),
            el("div", { class: "player-title" }, p.is_human && S.human_seat != null ? "You" : p.title))),
        el("div", { class: "player-score" }, "0"),
        el("div", { class: "progress" }, el("div", { style: { width: "0%" } })),
        el("div", { class: "badges" }));
      wrap.append(node);
    }
  }

  function renderPlayers(t, opts = {}) {
    const lead = Math.max(...t.scores);
    for (const p of S.players) {
      const node = $(`#p-${p.seat}`);
      if (!node) continue;
      const score = t.scores[p.seat];
      node.querySelector(".crown").hidden = !lead || score !== lead;
      const scoreEl = node.querySelector(".player-score");
      if (scoreEl.textContent !== fmt(score)) {
        scoreEl.textContent = fmt(score);
        if (opts.bump === p.seat) { scoreEl.classList.remove("bump"); void scoreEl.offsetWidth; scoreEl.classList.add("bump"); }
      }
      node.querySelector(".progress > div").style.width = `${Math.min(100, (score / S.target) * 100)}%`;
      const isActive = !S.terminal && t.active_player === p.seat;
      node.classList.toggle("active", isActive || (!!opts.forceActive && t.active_player === p.seat));
      node.classList.toggle("winner", S.terminal && S.winners.includes(p.seat));
      const badges = node.querySelector(".badges");
      badges.replaceChildren();
      if (S.terminal && S.winners.includes(p.seat)) badges.append(el("span", { class: "badge gold" }, "Winner"));
      if (t.trigger_player === p.seat) badges.append(el("span", { class: "badge gold" }, "Reached 10,000"));
      if (t.active_player === p.seat && !S.terminal) badges.append(el("span", { class: "badge turn" }, p.is_human ? "Your turn" : "Rolling"));
      if (!t.entered[p.seat]) badges.append(el("span", { class: "badge warn", title: `Needs ${fmt(S.entry_score)} in one turn to get on the board` },
        el("span", { class: "entry-long" }, "Not on the board"),
        el("span", { class: "entry-short" }, `Need ${fmt(S.entry_score)}`)));
    }
  }

  function renderTray(t, opts = {}) {
    const tray = $("#tray"), aside = $("#aside");
    const focused = tray.contains(document.activeElement) ? document.activeElement.dataset.index : null;
    tray.replaceChildren();
    aside.replaceChildren();
    if (opts.blank) {
      tray.append(el("span", { class: "empty" }, `${S.players[t.active_player].name} picks up the dice…`));
      return;
    }
    const humanTurn = opts.interactive;
    const selectableFaces = new Set();
    if (humanTurn) for (const l of S.legal) l.counts.forEach((c, i) => { if (c) selectableFaces.add(i + 1); });
    let key = 0;
    t.dice.forEach((face, i) => {
      if (t.saved[i]) {
        aside.append(dieEl(face, "small"));
        return;
      }
      key++;
      const cls = ["die"];
      if (humanTurn) {
        cls.push("clickable");
        if (!selectableFaces.has(face)) cls.push("dim");
        if (selected.has(i)) cls.push("selected");
        if (hint && hint.kept_indices.includes(i)) cls.push("hinted");
      }
      if (opts.keeping && opts.keeping.includes(i)) cls.push("keeping");
      if (opts.dead) cls.push("dead");
      if (opts.rolling && opts.rolling.includes(i)) cls.push("rolling");
      const d = dieEl(face, cls.slice(1).join(" "), humanTurn ? {
        type: "button", "data-index": i, "aria-pressed": String(selected.has(i)),
        "aria-label": `Die ${key} showing ${face}`,
        title: selectableFaces.has(face) ? "Select or deselect this die" : "This die can't score right now",
        onclick: () => toggleDie(i),
      } : null);
      tray.append(el("div", { class: "die-slot" }, d, el("span", { class: "die-key" }, humanTurn ? key : "")));
    });
    if (focused != null) tray.querySelector(`[data-index="${focused}"]`)?.focus({ preventScroll: true });
    aside.parentElement.classList.toggle("empty", !aside.children.length);
    if (!aside.children.length) aside.append(el("span", { class: "muted tiny" }, "—"));
  }

  function renderInfo(t) {
    $("#pot").textContent = fmt(t.pot);
    const chip = $("#bonus-chip");
    chip.classList.toggle("used", !t.has_bonus);
    chip.textContent = t.has_bonus ? "Bonus reroll ready"
      : (t.entered && t.entered[t.active_player] ? "No bonus (on the board)" : "Bonus reroll used");
    const banner = $("#final-banner");
    if (t.trigger_player !== null && t.trigger_player !== undefined && !S.terminal) {
      const remaining = t.final_turns_remaining;
      banner.hidden = false;
      banner.textContent = `Final round · Score to beat ${fmt(Math.max(...t.scores))} · ${remaining} turn${remaining === 1 ? "" : "s"} left`;
    } else banner.hidden = true;
    const ap = S.players[t.active_player];
    $("#turn-label").textContent = S.terminal ? "Game over" : ap.is_human && S.human_seat != null ? "Your turn" : `${ap.name}'s turn`;
  }

  function renderSnapshot(t, opts = {}) {
    renderPlayers(t, opts);
    renderInfo(t);
    renderTray(t, opts);
  }

  function legalFor(counts) {
    const key = counts.join(",");
    return S.legal.find((l) => l.counts.join(",") === key) || null;
  }
  function selectionCounts() {
    const c = [0, 0, 0, 0, 0, 0];
    for (const i of selected) c[S.dice[i] - 1]++;
    return c;
  }

  function renderControls() {
    const interactive = !!S && S.is_human_turn && !busy;
    const controls = $("#controls");
    controls.style.visibility = S && S.is_human_turn ? "visible" : "hidden";
    const rollBtn = $("#roll-btn"), bankBtn = $("#bank-btn"), bestBtn = $("#best-btn"), hintBtn = $("#hint-btn");
    hintBtn.hidden = !(settings.hints && S && S.hint_available);
    const preview = $("#preview");
    const msg = $("#message");
    if (!interactive) {
      [rollBtn, bankBtn, bestBtn, hintBtn].forEach((b) => (b.disabled = true));
      preview.replaceChildren();
      if (!S.is_human_turn) msg.textContent = "";
      return;
    }
    const me = S.players[S.active_player];
    if (S.bonus_pending) {
      bestBtn.disabled = true;
      hintBtn.disabled = false;
      rollBtn.disabled = false;
      bankBtn.disabled = false;
      const n = S.dice_remaining;
      rollBtn.firstChild.textContent = `Bonus reroll (${n} ${n === 1 ? "die" : "dice"}) `;
      bankBtn.firstChild.textContent = `Bank ${fmt(S.pot)} `;
      bankBtn.title = "Bank the pot and get on the board";
      $("#bank-wrap").title = bankBtn.title;
      preview.replaceChildren(el("span", { class: "bad" }, "No score!"), " Bank your pot of ", el("b", {}, fmt(S.pot)),
        " or use your bonus reroll on the same dice.");
      msg.className = "message info";
      msg.textContent = "";
      return;
    }
    bankBtn.firstChild.textContent = "Bank ";
    const counts = selectionCounts();
    const legal = selected.size ? legalFor(counts) : null;
    bestBtn.disabled = false;
    hintBtn.disabled = false;
    rollBtn.disabled = !(legal && legal.can_roll);
    bankBtn.disabled = !(legal && legal.can_bank);
    const remaining = S.dice_remaining - (legal ? legal.dice : 0);
    rollBtn.firstChild.textContent = legal ? (remaining === 0 ? "Roll all 6 (hot dice!) " : `Roll ${remaining} ${remaining === 1 ? "die" : "dice"} `) : "Roll ";
    let bankTip = "";
    if (!me.entered) {
      const after = S.pot + (legal ? legal.score : 0);
      bankTip = `You need ${fmt(S.entry_score)} in a single turn to get on the board (pot${legal ? " + selection" : ""} = ${fmt(after)}).`;
    }
    bankBtn.title = bankBtn.disabled ? (bankTip || "Select scoring dice to keep first") : "Bank the pot";
    $("#bank-wrap").title = bankBtn.title;

    preview.replaceChildren();
    if (!selected.size) {
      preview.append(el("span", {}, "Select dice to keep"));
      msg.className = "message info";
      msg.textContent = !me.entered ? `First bank needs ${fmt(S.entry_score)} in one turn.` : "";
    } else if (legal) {
      const total = S.pot + legal.score;
      preview.append(el("span", { class: "plus" }, `+${fmt(legal.score)}`), " → pot ", el("b", {}, fmt(total)));
      if (!me.entered && !legal.can_bank) preview.append(el("span", { class: "muted" }, ` · Need ${fmt(S.entry_score - total)} more`));
      if (legal.can_bank) {
        const after = me.score + total;
        preview.append(el("span", { class: "muted" }, ` · bank → ${fmt(after)}`));
      }
      msg.className = "message info";
      msg.textContent = "";
    } else {
      const score = scoreCounts(counts);
      preview.append(el("span", { class: "bad" }, score ? `${fmt(score)} — but not a legal keep` : "No score"));
      msg.className = "message";
      msg.textContent = explainIllegal(counts);
    }
  }

  function renderAll() {
    if (!S) return;
    $("#chat-form").hidden = !S.can_chat;
    const speaker = $("#chat-seat");
    if (S.can_chat && S.is_human_turn && speaker.dataset.turn !== String(S.turns_completed)) {
      speaker.dataset.turn = S.turns_completed;
      if (!$("#chat-input").value) speaker.value = S.active_player;
    }
    const interactive = S.is_human_turn && !busy;
    if (S.bonus_pending) renderSnapshot(tableFromState(S), { dead: true });
    else renderSnapshot(tableFromState(S), { interactive });
    renderControls();
    renderHint();
  }

  // ---------------------------------------------------------------- overlay + bubbles
  function showOverlay(cls, title, sub) {
    const o = $("#overlay");
    o.className = "overlay " + cls;
    o.replaceChildren(el("div", {}, title, sub ? el("small", {}, sub) : null));
    o.hidden = false;
    // restart the animation
    o.style.animation = "none"; void o.offsetWidth; o.style.animation = "";
  }
  const hideOverlay = () => { $("#overlay").hidden = true; };

  // Bot speech goes to one side panel (avatar + name + bubble) instead of
  // floating over the table, so it never covers the dice.
  function clearBubbles() {
    const box = $("#speaker");
    box.hidden = true;
    box.replaceChildren();
  }
  function showBubble(seat, content) {
    const p = player(seat);
    const box = $("#speaker");
    if (!p) return;
    const list = $("#chat");
    const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    box.style.setProperty("--accent", p.accent);
    box.replaceChildren(
      el("div", { class: "speaker-head" }, avatarImg(p.avatar_url, "avatar"),
        el("div", {}, el("div", { class: "player-name" }, p.name), el("div", { class: "player-title" }, p.title || ""))),
      el("div", { class: "bubble" }, content));
    box.hidden = false;
    if (follow) list.scrollTop = list.scrollHeight;
  }

  function moveText(m) {
    if (m.bonus_choice) return [el("span", {}, m.roll ? "bonus reroll" : "bank the pot")];
    return [el("span", {}, ...miniDice(m.faces || m.kept_faces), ` +${fmt(m.score)} · ${m.roll ? "roll" : "bank"}`)];
  }

  function botBubble(step) {
    const parts = step.bonus_choice
      ? [el("div", {}, el("b", {}, "No score! "), step.roll ? "Takes the bonus reroll." : el("b", {}, `Banks ${fmt(step.pot_after)} instead.`))]
      : [el("div", {}, el("b", {}, "Keeps "), ...miniDice(step.kept_faces), ` +${fmt(step.score)} → `,
      el("b", {}, step.roll ? (step.hot_dice ? "hot dice, rolls 6!" : "rolls again") : `banks ${fmt(step.pot_after)}`))];
    if (step.comment) parts.push(el("div", { class: "comment" }, `“${step.comment}”`));
    if (step.agent_error) parts.push(el("div", { class: "muted tiny" }, "(agent didn't answer, played a fallback move)"));
    if (settings.think && step.thinking && step.thinking.win_prob !== null && step.thinking.win_prob !== undefined) {
      parts.push(el("div", {}, "Win chance ", el("span", { class: "win" }, pct(step.thinking.win_prob)),
        el("span", { class: "muted" }, ` · ${step.thinking.num_moves} options`)));
      for (const alt of step.thinking.alternatives.slice(0, 3)) {
        parts.push(el("div", { class: "alt" + (alt.action === step.action ? " chosen" : "") }, el("span", {}, ...moveText(alt)), el("span", {}, pct(alt.win_prob))));
      }
    }
    return parts;
  }

  // ---------------------------------------------------------------- event log + animation
  function setupChat(st) {
    const humans = st.players.filter(p => p.is_human);
    const select = $("#chat-seat");
    delete select.dataset.turn;
    select.replaceChildren(...humans.map(p => el("option", { value: p.seat }, p.name)));
    $("#chat-as").hidden = humans.length < 2;
    $("#chat-input").placeholder = humans.length ? "Say something…" : "Chat as spectator…";
    $("#chat-input").value = "";
    $("#chat-feedback").textContent = "";
    $("#chat-send").disabled = false;
    $("#chat-form").hidden = !st.can_chat;
  }

  async function sendChat(event) {
    event.preventDefault();
    const input = $("#chat-input"), button = $("#chat-send"), feedback = $("#chat-feedback");
    const comment = input.value.trim(), speaker = $("#chat-seat").value;
    if (!S?.can_chat || !comment || button.disabled) return;
    const id = S.id;
    button.disabled = true;
    feedback.textContent = "Sending…";
    try {
      const { chat } = await api("POST", `games/${id}/chat`, { seat: speaker === "" ? null : Number(speaker), comment });
      if (S?.id !== id) return;
      appendChat(chat);
      if (input.value.trim() === comment) input.value = "";
      feedback.textContent = "";
      if (window.TioTalk?.ready) void answerChat(chat);
    } catch (e) {
      if (S?.id === id) feedback.textContent = e.message;
    } finally {
      if (S?.id === id) button.disabled = false;
    }
  }

  let chatJob;
  function autoChat(events, remark, opening = false) {
    if ((chatJob && !chatJob.aborted) || !window.TioTalk?.ready || !S?.can_chat) return;
    if (opening || remark || events.some(e => e.type === "bank" || e.type === "bust" || e.hot_dice)) {
      void answerChat(null, {events, remark, opening});
    }
  }

  async function answerChat(ask, trigger) {
    const talk = window.TioTalk, id = S.id, signal = talk.begin();
    chatJob = signal;
    let generating = false;
    const feedback = $("#chat-feedback");
    const active = () => !signal.aborted && S?.id === id && !S.terminal;
    try {
      const st = await api("GET", "games/" + id);
      if (!active() || st.terminal) return;
      let plan;
      if (ask) {
        const previous = st.chat.slice(0, st.chat.findLastIndex(m => m.human));
        const bot = talk.choose(st, ask, previous);
        if (bot) plan = {bot, turn:ask.turn, messages:talk.prompt(st, bot.seat, ask, previous)};
      } else {
        plan = talk.automatic(st, trigger.events, trigger.remark, trigger.opening);
      }
      // At most one response to the original turn comment, never a reply chain.
      for (let i = 0; plan && i < 2; i++) {
        const {bot, turn, messages} = plan;
        feedback.textContent = bot.name + " is typing…";
        generating = true;
        const comment = await talk.reply(messages, signal);
        generating = false;
        if (!active()) return;
        feedback.textContent = "";
        if (!ask && S.turns_completed > turn + 1) return;
        const { chat } = await api("POST", "games/" + id + "/chat-reply",
          {seat:bot.seat, turn, comment, automatic:!ask, to:ask?.seat});
        if (!active()) return;
        if (!chat) {
          if (ask) feedback.textContent = "No new reply this time.";
          return;
        }
        appendChat(chat);
        if (!plan.followUp || S.turns_completed > turn) return;
        st.chat.push(chat);
        plan = talk.reaction(st, chat);
      }
    } catch (e) {
      if (active()) {
        feedback.textContent = generating ? "Regular banter is still on." : "Chat error · " + talk.diagnostic(e);
        if (generating) await talk.resetAfterFailure(e);
        console.warn("Local chat", e);
      }
    } finally {
      if (chatJob === signal) chatJob = null;
    }
  }

  function appendChat({ seat, turn, comment, bust, human, winner, mood, replyTo, generated }) {
    if (generated) mood = "Local Qwen";
    const list = $("#chat");
    const follow = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
    const p = seat === null ? { name: "Spectator", avatar_url: "avatars/human.svg" } : player(seat);
    list.append(el("li", { class: human ? "human-chat" : "", "data-winner": winner ? seat : null, "data-reply": replyTo }, avatarImg(p.avatar_url, ""),
      el("div", {}, el("strong", {}, p.name), el("span", { class: "muted tiny" }, winner ? " · Last word" : replyTo != null ? ` · Reply to ${player(replyTo).name}` : ` · Turn ${turn}${bust ? " · Bust" : ""}${mood ? " · " + mood : ""}`),
        el("div", {}, comment))));
    if (list.childElementCount > 400) list.firstElementChild.remove();
    if (follow) list.scrollTop = list.scrollHeight;
    if (!human) $("#chat-status").textContent = "";
  }

  function logLine(ev) {
    const p = player(ev.player);
    const who = p ? el("span", { class: "who" }, p.name) : null;
    const snap = ev.snapshot;
    switch (ev.type) {
      case "turn_start": return { cls: "sep", body: [`— ${p.name}'s turn —`] };
      case "roll": return { body: [who, " rolled ", ...miniDice(ev.indices.map((i) => snap.dice[i]))] };
      case "keep": return { body: [who, " kept ", ...miniDice(ev.faces), ` +${fmt(ev.score)} (pot ${fmt(snap.pot)})`, ev.hot_dice ? " — hot dice!" : "", ev.roll ? "" : ""] };
      case "bonus_offer": return { cls: "bust", body: ["No score! ", who, ` can bank ${fmt(ev.pot)} or use the bonus reroll.`] };
      case "bonus_reroll": return { cls: "bust", body: ["No score! ", who, " uses the bonus reroll."] };
      case "bust": return { cls: "bust", body: [who, ` busts${ev.lost ? `, losing ${fmt(ev.lost)}` : ""}.`] };
      case "bank": return { cls: "bank", body: [who, ` banks ${fmt(ev.amount)} → ${fmt(ev.score)}`] };
      case "final_round": return { cls: "final", body: [who, ` reached ${fmt(ev.score)}! Everyone else gets one last turn.`] };
      case "game_over": {
        const names = ev.winners.map((s) => S.players[s].name).join(" & ");
        return { cls: "final", body: [`Game over — ${names} win${ev.winners.length === 1 ? "s" : ""}!`] };
      }
      default: return { body: [ev.type] };
    }
  }
  function appendLog(ev) {
    if (ev.seq <= lastLogSeq) return;
    lastLogSeq = ev.seq;
    const { cls, body } = logLine(ev);
    const p = player(ev.player);
    const li = el("li", { class: cls || "", style: p ? { "--accent": p.accent } : undefined }, ...body);
    const list = $("#log");
    list.append(li);
    while (list.children.length > 250) list.firstChild.remove();
    list.scrollTop = list.scrollHeight;
  }

  async function animateEvents(events, f, token) {
    for (const ev of events) {
      if (token !== botLoopToken) return;
      appendLog(ev);
      const t = ev.snapshot;
      switch (ev.type) {
        case "turn_start":
          hideOverlay();
          clearBubbles();
          renderSnapshot(t, { blank: true });
          await sleep(450 * f);
          break;
        case "roll":
          hideOverlay();
          renderSnapshot(t, { rolling: ev.indices });
          await sleep(650 * f);
          break;
        case "keep":
          renderSnapshot(t, {});
          if (ev.hot_dice) { showOverlay("hot", "HOT DICE!", "all six set aside — roll them all again"); await sleep(1100 * f); }
          else await sleep(250 * f);
          break;
        case "bonus_offer":
          renderSnapshot(t, { dead: true });
          showOverlay("bonus", "No score!", `bank ${fmt(ev.pot)} or use the bonus reroll?`);
          await sleep(1300 * f);
          break;
        case "bonus_reroll":
          renderSnapshot(t, { dead: true });
          showOverlay("bonus", "No score!", "bonus reroll used — the pot is safe");
          await sleep(1500 * f);
          break;
        case "bust":
          if (ev.chat) appendChat(ev.chat);
          renderSnapshot(t, { dead: true });
          showOverlay("bust", "BUST!", ev.lost ? `${player(ev.player).name} loses ${fmt(ev.lost)}` : "no scoring dice");
          await sleep(1800 * f);
          break;
        case "bank":
          renderSnapshot(t, { bump: ev.player });
          showOverlay("bank", `+${fmt(ev.amount)}`, `${player(ev.player).name} banks → ${fmt(ev.score)}`);
          await sleep(1300 * f);
          break;
        case "final_round":
          renderSnapshot(t, {});
          showOverlay("final", "FINAL ROUND", `${player(ev.player).name} reached ${fmt(ev.score)}`);
          await sleep(1900 * f);
          break;
        default:
          break;
      }
    }
    hideOverlay();
  }

  // ---------------------------------------------------------------- bot loop
  async function runBots() {
    const token = ++botLoopToken;
    if (!S) return;
    if (S.terminal) { showGameOver(); return; }
    if (S.is_human_turn) { busy = false; renderAll(); return; }
    busy = true;
    renderAll();
    try {
      while (S && !S.terminal && !S.is_human_turn) {
        const f = botFactor();
        await sleep(500 * f);
        if (token !== botLoopToken) return;
        const current = player(S.active_player);
        if (current.local_ai) $("#chat-status").textContent = `${current.name} is thinking…`;
        const res = await api("POST", `games/${S.id}/bot-step`);
        window.TioRecords.track(store, res.state, res.events);
        if (token !== botLoopToken) return;
        const step = res.step;
        if (current.local_ai) {
          $("#chat-status").textContent = step.agent_error ? `${current.name} couldn't answer and played a fallback move.` : "";
        }
        if (step.chat) appendChat(step.chat);
        // 1) show which dice the bot keeps
        const before = tableFromState(S);
        if (f > 0) {
          renderSnapshot(before, { keeping: step.kept_indices, forceActive: true });
          showBubble(step.seat, botBubble(step));
          const thinkingShown = settings.think && step.thinking;
          await sleep((thinkingShown ? 1500 : 1000) * f);
        } else if (settings.think && step.thinking) {
          showBubble(step.seat, botBubble(step));
        }
        if (token !== botLoopToken) return;
        // 2) roll / bank consequences
        await animateEvents(res.events, f, token);
        if (token !== botLoopToken) return;
        S = res.state;
        autoChat(res.events, step.chat);
        if (f > 0 && !step.roll) clearBubbles();
        renderSnapshot(tableFromState(S), {});
      }
    } catch (e) {
      if (token !== botLoopToken) return;
      busy = false;
      $("#message").className = "message";
      $("#message").textContent = "Bot error: " + e.message + " — click the table to retry.";
      $("#tray").addEventListener("click", () => runBots(), { once: true });
      return;
    }
    if (token !== botLoopToken) return;
    busy = false;
    clearBubbles();
    selected.clear();
    hint = null;
    renderAll();
    if (S.terminal) showGameOver();
  }

  // ---------------------------------------------------------------- human actions
  function toggleDie(i) {
    if (!S || !S.is_human_turn || busy || S.saved[i] || S.bonus_pending) return;
    if (selected.has(i)) selected.delete(i); else selected.add(i);
    renderAll();
  }

  function selectBest() {
    if (!S || !S.is_human_turn || busy || S.bonus_pending || !S.legal.length) return;
    const best = S.legal.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.dice < a.dice) ? b : a));
    selectCounts(best.counts);
  }
  function selectCounts(counts) {
    selected.clear();
    const need = counts.slice();
    S.dice.forEach((face, i) => { if (!S.saved[i] && need[face - 1] > 0) { selected.add(i); need[face - 1]--; } });
    renderAll();
  }

  async function act(kind) {
    if (!S || !S.is_human_turn || busy) return;
    const btn = kind === "roll" ? $("#roll-btn") : $("#bank-btn");
    if (btn.disabled && !S.bonus_pending) {
      const msg = $("#message");
      msg.className = "message";
      if (!selected.size) msg.textContent = "Select at least one scoring die to keep first.";
      else if (kind === "bank") msg.textContent = btn.title;
      return;
    }
    busy = true;
    renderControls();
    const token = botLoopToken;
    try {
      const res = await api("POST", `games/${S.id}/action`, { indices: S.bonus_pending ? [] : [...selected], action: kind });
      window.TioRecords.track(store, res.state, res.events);
      selected.clear();
      hint = null;
      renderHint();
      await animateEvents(res.events, humanFactor(), token);
      if (token !== botLoopToken) return;
      S = res.state;
      autoChat(res.events);
      busy = false;
      renderAll();
      runBots();
    } catch (e) {
      busy = false;
      $("#message").className = "message";
      $("#message").textContent = e.message;
      renderControls();
    }
  }

  async function askHint() {
    if (!S || !S.is_human_turn || busy) return;
    const box = $("#hint-box");
    box.hidden = false;
    box.replaceChildren(el("span", { class: "muted" }, "Asking the champion…"));
    try {
      const res = await api("POST", `games/${S.id}/hint`);
      hint = res.hint;
    } catch (e) {
      hint = null;
      box.replaceChildren(el("span", {}, "Hint unavailable: " + e.message));
      return;
    }
    renderAll();
  }

  function renderHint() {
    const box = $("#hint-box");
    if (!hint || !S || !S.is_human_turn || !settings.hints) { box.hidden = true; return; }
    const persona = personas.find((p) => p.id === hint.persona_id);
    box.hidden = false;
    if (hint.bonus_choice) {
      box.replaceChildren(
        persona ? avatarImg(persona.avatar_url, "") : null,
        el("div", {},
          el("b", {}, `${hint.persona_name} would ${hint.roll ? "use the bonus reroll" : `bank the ${fmt(hint.pot_after)}`}`),
          el("div", { class: "muted tiny" }, `Estimated win chance after that move: ${pct(hint.win_prob)}`)),
        el("div", { class: "alts" }, "Other option: ",
          ...hint.alternatives.slice(1, 2).map((a) => el("span", {}, ...moveText(a), ` ${pct(a.win_prob)}`))));
      return;
    }
    box.replaceChildren(
      persona ? avatarImg(persona.avatar_url, "") : null,
      el("div", {},
        el("b", {}, `${hint.persona_name} would keep `), ...miniDice(hint.kept_faces), ` (+${fmt(hint.score)}) and `,
        el("b", {}, hint.roll ? (hint.hot_dice ? "roll all six" : "roll") : "bank"),
        el("div", { class: "muted tiny" }, `Estimated win chance after that move: ${pct(hint.win_prob)}`)),
      el("button", { class: "btn small secondary", onclick: () => { selected = new Set(hint.kept_indices); renderAll(); } }, "Select it"),
      el("div", { class: "alts" }, "Other options: ",
        ...hint.alternatives.slice(1, 4).map((a, k) => el("span", {}, k ? " · " : "", ...moveText(a), ` ${pct(a.win_prob)}`))));
  }

  // ---------------------------------------------------------------- game over
  function closingLine(msg) {
    const reply = msg.replyTo != null;
    const attr = reply ? "data-reply" : "data-winner";
    if (!$(`#chat [${attr}="${reply ? msg.replyTo : msg.seat}"]`)) appendChat(msg);
    return el("p", { class: reply ? "closing-reply" : "" },
      el("strong", {}, player(msg.seat).name), ` “${msg.comment}”`);
  }

  function showLastWords() {
    const box = $("#last-words");
    box.replaceChildren();
    if (!S.last_words || S.truncated) return;
    for (const msg of S.last_words) {
      box.append(closingLine(msg));
      const reply = S.last_replies?.find(m => m.replyTo === msg.seat);
      if (reply) box.append(closingLine(reply));
    }
    for (const seat of S.winners) {
      const p = player(seat);
      if (!p.is_human || S.last_words.some(m => m.seat === seat)) continue;
      const label = `${p.name}, give your victory speech`;
      const input = el("input", { placeholder: "Say something…", "aria-label": label, maxlength: 160, required: true });
      const send = el("button", { type: "submit", class: "btn primary small" }, "Send");
      const status = el("span", { class: "tiny", role: "status" });
      const form = el("form", {}, el("strong", {}, label), el("div", { class: "chat-row" }, input, send), status);
      if (S.players.some(p => p.local_ai)) status.textContent = S.players.some(p => p.provider === "openrouter") ? "May be shared with OpenRouter for a reply." : "Shared with local AI for a possible reply.";
      form.onsubmit = async event => {
        event.preventDefault();
        const comment = input.value.trim();
        if (!comment || send.disabled) return;
        const id = S.id;
        send.disabled = true;
        try {
          status.textContent = "Waiting for the table…";
          input.readOnly = true;
          const { chat, reply } = await api("POST", `games/${id}/last-word`, { seat, comment });
          if (S?.id !== id) return;
          S.last_words.push(chat);
          if (reply) (S.last_replies ??= []).push(reply);
          form.replaceWith(closingLine(chat), ...(reply ? [closingLine(reply)] : []));
        } catch (e) {
          status.textContent = e.message;
          input.readOnly = false;
          send.disabled = false;
        }
      };
      box.append(form);
    }
  }

  function showGameOver() {
    if (!S || !S.terminal) return;
    const winners = S.winners.map((s) => S.players[s]);
    const humanWon = S.winners.includes(S.human_seat);
    const title = $("#go-title");
    const w = winners[0];
    title.replaceChildren(
      avatarImg(w.avatar_url, ""),
      el("h2", {}, humanWon ? (winners.length > 1 ? "A shared victory!" : "You win!") : `${winners.map((x) => x.name).join(" & ")} win${winners.length > 1 ? "" : "s"}`),
      el("div", { class: "muted" }, S.truncated ? "The game hit the turn limit." : humanWon ? "Ten thousand and change. Well rolled." : S.human_seat == null ? `${fmt(w.score)} points` : "Better luck next time."));
    showLastWords();
    const ranking = S.players.slice().sort((a, b) => b.score - a.score);
    $("#go-standings").replaceChildren(...ranking.map(p =>
      el("li", { class: S.winners.includes(p.seat) ? "win" : "" },
        el("span", { class: "rank" }, ranking.findIndex(other => other.score === p.score) + 1), avatarImg(p.avatar_url, ""),
        el("span", {}, p.name, p.score > 0 && S.winners.includes(p.seat) ? crown() : null, p.is_human ? "" : el("span", { class: "muted tiny" }, ` · ${p.title}`)),
        el("span", { class: "sc" }, fmt(p.score)))));
    $("#gameover").hidden = false;
  }

  function rematch() {
    if (!S) return;
    const c = { ...S.config };
    if (!approveCloud(c.opponents)) return;
    if (c.seed !== null && c.seed !== undefined) c.seed = Number(c.seed) + 1;
    $("#gameover").hidden = true;
    api("POST", "games", c).then(enterGame).catch((e) => alert(e.message));
  }

  // ---------------------------------------------------------------- records
  const recordFields = [
    ["bank", "Best turn", "Points banked in one turn"],
    ["rolls", "Longest roll streak", "Scoring rolls in a row in one turn"],
    ["score", "High score", "Points at the end of a game"],
    ["hot", "Hot dice", "Times all six dice scored in one game"],
    ["fastest", "Fastest game", "Total turns around the table"],
    ["fastWin", "Quickest win", "Own turns to victory"],
    ["lost", "Biggest bust", "Points lost in one roll"],
    ["margin", "Biggest defeat", "Points behind the winner"],
    ["bustRun", "Bust streak", "Consecutive turns ending in a bust"],
    ["beforeEntry", "Slow start", "Busts before the first 1,000 bank"],
  ];

  function recordList(record) {
    return el("dl", { class: "record-list" }, ...recordFields.map(([key, title, note]) =>
      el("div", {},
        el("dt", {}, title, el("small", {}, note)),
        el("dd", {}, record?.[key] == null ? "—" : fmt(record[key])))));
  }

  function resultStrip(r) {
    const wins = r?.wins || 0, losses = r?.losses || 0, ties = r?.ties || 0;
    return el("div", { class: "results" },
      ...[[wins + losses + ties, "Games"], [wins, "Wins"], [losses, "Losses"], [ties, "Shared"]]
        .map(([n, label]) => el("div", {}, el("b", {}, fmt(n)), label)));
  }

  function renderStats(bots) {
    const records = store.get("records", {})?.players || {};
    const body = $("#stats-body");
    $("#my-records").setAttribute("aria-pressed", String(!bots));
    $("#bot-records").setAttribute("aria-pressed", String(bots));
    if (!bots) {
      body.replaceChildren(resultStrip(records.you), recordList(records.you));
      if (!records.you) body.prepend(el("p", { class: "stats-note" }, "Finish a game to set your first records."));
      return;
    }
    body.replaceChildren(el("p", { class: "stats-note muted" }, "Tap a player for details. Each seat counts separately, even when the same bot plays twice."));
    for (const p of personas) {
      const r = records[p.id];
      body.append(el("details", { class: "bot-record card", style: { "--accent": p.accent } },
        el("summary", {}, avatarImg(p.avatar_url),
          el("div", {}, el("strong", {}, p.name),
            el("small", {}, r ? `${r.wins} won · ${r.losses} lost · ${r.ties} shared` : "No games yet"))),
        r ? resultStrip(r) : el("p", { class: "stats-note muted" }, `Finish a game with ${p.name} to see records here.`),
        r ? recordList(r) : null));
    }
  }

  // ---------------------------------------------------------------- wiring
  function wire() {
    if (window.TioAI) window.wireAI(window.TioAI, el, loadPersonas, store);
    document.querySelectorAll("[data-stats]").forEach(button => button.addEventListener("click", () => {
      renderStats(false);
      $("#stats").showModal();
      $("#stats").scrollTop = 0;
    }));
    $("#my-records").onclick = () => renderStats(false);
    $("#bot-records").onclick = () => renderStats(true);
    const options = $("#options-btn");
    options.addEventListener("click", () => {
      options.setAttribute("aria-expanded", options.getAttribute("aria-expanded") !== "true");
    });
    const speed = $("#speed"), think = $("#think"), hints = $("#hints");
    speed.value = settings.speed;
    think.checked = settings.think;
    hints.checked = settings.hints;
    speed.addEventListener("change", () => { settings.speed = speed.value; store.set("speed", speed.value); });
    think.addEventListener("change", () => { settings.think = think.checked; store.set("think", think.checked); if (!think.checked) clearBubbles(); });
    hints.addEventListener("change", () => { settings.hints = hints.checked; store.set("hints", hints.checked); if (!hints.checked) hint = null; if (S) renderAll(); });

    window.TioTalk?.setup(() => {
      if (S?.can_chat) {
        $("#chat-panel h2").textContent = "Table talk · " + window.TioTalk.backend;
        $("#chat-feedback").textContent = "";
        autoChat([], null, true);
      }
    });
    $("#human-count").addEventListener("change", setupHumans);
    $("#banter").value = store.get("banter", "normal");
    $("#seat").value = store.get("seat", "random");
    setupHumans();
    $("#chat-form").addEventListener("submit", sendChat);
    $("#start-btn").addEventListener("click", () => startGame(lobbyConfig()));
    $("#roll-btn").addEventListener("click", () => act("roll"));
    $("#bank-btn").addEventListener("click", () => act("bank"));
    $("#bank-wrap").addEventListener("click", (e) => { if ($("#bank-btn").disabled && e.target === $("#bank-wrap")) act("bank"); });
    $("#best-btn").addEventListener("click", selectBest);
    $("#hint-btn").addEventListener("click", askHint);
    $("#leave-btn").addEventListener("click", () => { if (!S || S.terminal || confirm("Leave this game?")) showLobby(); });
    $("#brand").addEventListener("click", () => { if (!S || S.terminal || confirm("Leave this game?")) showLobby(); });
    $("#go-lobby").addEventListener("click", showLobby);
    $("#go-view").addEventListener("click", () => { $("#gameover").hidden = true; });
    $("#go-rematch").addEventListener("click", rematch);
    $("#rules-btn").addEventListener("click", () => { $("#rules").hidden = false; });
    $("#rules-close").addEventListener("click", () => { $("#rules").hidden = true; });
    $("#rules").addEventListener("click", (e) => { if (e.target.id === "rules") $("#rules").hidden = true; });
    document.querySelectorAll(".mini-dice").forEach((n) => n.append(...miniDice(n.dataset.faces.split(",").map(Number))));

    document.addEventListener("keydown", (e) => {
      if ($("#stats").open || $("#ai-dialog")?.open) return;
      if ($("#chat-form").contains(e.target) || $("#last-words").contains(e.target) || (e.target.matches && e.target.matches("input, select, textarea")) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Escape") {
        if (!$("#rules").hidden) { $("#rules").hidden = true; return; }
        selected.clear(); renderAll(); return;
      }
      if (!S || $("#table").hidden) return;
      if (/^[1-6]$/.test(e.key)) {
        const avail = S.dice.map((_, i) => i).filter((i) => !S.saved[i]);
        const i = avail[Number(e.key) - 1];
        if (i !== undefined) toggleDie(i);
      } else if (e.key === "r" || e.key === "R") act("roll");
      else if (e.key === "b" || e.key === "B") act("bank");
      else if (e.key === "a" || e.key === "A") selectBest();
      else if ((e.key === "h" || e.key === "H") && settings.hints) askHint();
      else if (e.key === "Enter" && S.terminal) showGameOver();
    });
  }

  async function resume() {
    const fromHash = location.hash.replace(/^#/, "");
    const id = fromHash || store.get("game", null);
    if (!id) return;
    try {
      const st = await api("GET", `games/${id}`);
      if (!approveCloud(st.config.opponents)) { showLobby(); return; }
      if (!st.terminal && st.players.some(p => p.local_ai && p.provider !== "openrouter") &&
          !confirm("Resume this game and send turns to your local AI server?")) {
        showLobby();
        return;
      }
      if (!st.terminal || fromHash) { enterGame(st); if (st.terminal) showGameOver(); }
      else store.del("game");
    } catch {
      store.del("game");
      try { history.replaceState(null, "", location.pathname); } catch { /* ignore */ }
    }
  }

  wire();
  loadPersonas().then(resume);
})();
