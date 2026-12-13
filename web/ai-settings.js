/* Browser only. Persona files contain no account, endpoint or game settings. */
(() => {
  "use strict";
  const $ = selector => document.querySelector(selector);
  const apiKey = "tiotusen.openrouter.session";
  function sessionKey() {
    try { return sessionStorage.getItem(apiKey) || ""; } catch { return ""; }
  }
  function newId() {
    return "guest-" + Array.from(crypto.getRandomValues(new Uint8Array(12)), n => n.toString(16).padStart(2, "0")).join("");
  }
  function download(ai, players) {
    const data = { format: "tiotusen-players-v1", players: players.map(ai.guest) };
    const link = document.createElement("a");
    link.download = "tiotusen-players.json";
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  }

  window.wireAI = (ai, el, loadPersonas, store) => {
    const dialog = $("#ai-dialog"), editor = $("#guest-dialog"), form = $("#ai-form");
    const enabled = $("#ai-enable"), cloud = $("#router-enable"), test = $("#ai-test"), save = $("#ai-save");
    const keyInput = $("#router-key"), result = $("#ai-result"), status = $("#guest-status");
    const open = $("#ai-open"), library = $("#ai-library");
    let key = sessionKey();
    const previous = store.get("localAI", null);
    let config = { ...ai.defaults, ...(previous || { guests: [] }) };
    config.guests = ai.library(config);
    config.routerEnabled = !!(key && config.routerEnabled);
    let testing = false, verified = {}, generation = 0, detected, editing;
    const fields = ai.profiles.slice(0, 3).map(p => {
      const field = el("input", { list: "ai-options", placeholder: "Auto-detect", maxlength: 180 });
      $("#ai-models").append(el("label", { class: "field" }, p.name, field));
      return [p.id, field];
    });

    function apply() {
      ai.configure({ ...config, routerKey: key });
      open.textContent = "AI players · " + (config.enabled || config.routerEnabled ? "On" : "Off");
    }
    function persist(next) {
      // Surface quota failures instead of claiming the library was saved.
      localStorage.setItem("tiotusen.localAI", JSON.stringify(next));
      config = next;
      apply();
      loadPersonas();
      render();
    }

    function render() {
      const list = $("#guest-list");
      list.replaceChildren();
      $("#guest-export").disabled = !config.guests.length;
      for (const p of config.guests) {
        const remote = p.provider === "openrouter";
        const active = remote ? config.routerEnabled : config.enabled;
        const provider = remote ? "OpenRouter" : "Local AI";
        const action = (label, onclick) => el("button", { class: "btn small ghost", onclick }, label);
        list.append(el("article", { class: "guest-card" },
          el("div", { class: "guest-summary" },
            el("img", { class: "avatar", alt: "", src: "avatars/" + p.avatar + ".svg" }),
            el("div", {}, el("strong", {}, p.name),
              el("div", { class: "muted tiny" }, p.strategy + " · " + p.talk),
              el("div", { class: "tiny" }, provider + (active ? "" : " off") + " · " + (p.model || "Default model")))),
          el("p", {}, p.voice),
          el("div", { class: "ai-actions" },
            action("Edit", () => edit(p)),
            action("Export", () => download(ai, [p])),
            action("Delete", () => {
              if (!confirm("Delete " + p.name + " from your saved players?")) return;
              saveGuests(config.guests.filter(g => g.id !== p.id), "Player removed.");
            }))));
      }
      if (!config.guests.length) list.append(el("p", { class: "muted" }, "Create your first player or import a collection."));
    }
    function saveGuests(guests, message) {
      try {
        persist({ ...config, guests });
        status.textContent = message;
        return true;
      } catch { status.textContent = "Could not save players. Check browser storage."; return false; }
    }
    const avatar = $("#guest-avatar"), provider = $("#guest-provider"), model = $("#guest-model");
    for (const id of ai.avatars) avatar.add(new Option(({ v32: "Siv", gambler: "Gunnar", marta: "Märta" })[id] || id[0].toUpperCase() + id.slice(1), id));
    for (const name of Object.keys(ai.strategies)) $("#guest-strategy").add(new Option(name));
    avatar.onchange = () => { $("#guest-image").src = "avatars/" + avatar.value + ".svg"; };
    function modelHelp() {
      const remote = provider.value === "openrouter";
      model.setAttribute("list", remote ? "free-models" : "ai-options");
      $("#guest-help").textContent = remote ? "Use openrouter/free or a model ID ending in :free." : "Leave blank to use the first detected local model.";
    }
    provider.onchange = () => { model.value = ""; modelHelp(); };
    function edit(p) {
      editing = p?.id;
      $("#guest-title").textContent = p ? "Edit player" : "New player";
      $("#guest-error").textContent = "";
      $("#ai-name").value = p?.name || "";
      $("#ai-voice").value = p?.voice || "";
      avatar.value = p?.avatar || "ada";
      avatar.onchange();
      $("#guest-strategy").value = p?.strategy || "Balanced";
      $("#guest-talk").value = p?.talk || "Normal";
      provider.value = p?.provider || (config.routerEnabled && !config.enabled ? "openrouter" : "local");
      model.value = p?.model || "";
      modelHelp();
      editor.showModal();
      $("#ai-name").focus();
    }
    $("#guest-close").onclick = () => editor.close();
    $("#guest-new").onclick = () => edit();
    $("#guest-form").onsubmit = e => {
      e.preventDefault();
      try {
        const p = { id: editing || newId(), ...ai.guest({
          name: $("#ai-name").value, voice: $("#ai-voice").value, avatar: avatar.value,
          strategy: $("#guest-strategy").value, talk: $("#guest-talk").value, provider: provider.value, model: model.value
        }) };
        const guests = editing ? config.guests.map(g => g.id === editing ? p : g) : [...config.guests, p];
        if (!saveGuests(guests, p.name + " saved.")) throw new Error(status.textContent);
        editor.close();
      } catch (error) { $("#guest-error").textContent = error.message; }
    };
    $("#guest-export").onclick = () => download(ai, config.guests);
    $("#guest-import").onclick = () => $("#guest-file").click();
    $("#guest-file").onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      e.target.value = "";
      try {
        const data = JSON.parse(await file.text());
        if (data.format !== "tiotusen-players-v1" || !Array.isArray(data.players) || !data.players.length) throw new Error("Choose a TioTusen players JSON file.");
        const incoming = data.players.map(p => ({ id: newId(), ...ai.guest(p) }));
        if (confirm("Add " + incoming.length + " saved player(s)? Existing players and connections will stay unchanged.")) {
          saveGuests([...config.guests, ...incoming], "Imported " + incoming.length + " player(s).");
        }
      } catch (error) { status.textContent = "Import failed. " + error.message; }
    };

    function read() {
      return { enabled: enabled.checked, url: $("#ai-url").value.trim(),
        routerEnabled: cloud.checked, routerModel: $("#router-model").value.trim(),
        presetProvider: $("#preset-provider").value, guests: config.guests,
        temperature: Number($("#ai-temperature").value), talk: $("#ai-talk").checked, bust: $("#ai-bust").checked,
        models: Object.fromEntries(fields.map(([id, field]) => [id, field.value.trim()])) };
    }
    // Disabling one connection never requires another test of the other one.
    const signature = o => ({
      local: JSON.stringify([o.url, o.models]),
      remote: JSON.stringify([o.routerModel, keyInput.value.trim()])
    });
    function checked(options) {
      const current = signature(options);
      return (!options.enabled || verified.local === current.local) &&
        (!options.routerEnabled || verified.remote === current.remote);
    }
    function update() {
      const on = enabled.checked || cloud.checked;
      for (const [id, show] of [["#ai-local", enabled.checked], ["#ai-router", cloud.checked], ["#ai-settings", on]]) {
        $(id).hidden = $(id).disabled = !show;
      }
      $("#preset-field").hidden = !(enabled.checked && cloud.checked);
      $("#ai-bust").disabled = !$("#ai-talk").checked;
      test.disabled = testing;
      save.disabled = on && (testing || !checked(read()));
    }
    function statusText(message, error = false) {
      result.textContent = message;
      result.classList.toggle("bad", error);
    }
    function showLibrary(show) {
      library.hidden = !show;
      form.hidden = show;
      $("#show-library").setAttribute("aria-pressed", String(show));
      $("#show-providers").setAttribute("aria-pressed", String(!show));
      dialog.scrollTop = 0;
    }
    $("#show-library").onclick = () => showLibrary(true);
    $("#show-providers").onclick = () => showLibrary(false);
    open.hidden = false;
    apply();
    open.onclick = () => {
      enabled.checked = config.enabled;
      cloud.checked = config.routerEnabled;
      keyInput.value = key;
      $("#router-model").value = config.routerModel || "openrouter/free";
      $("#preset-provider").value = config.presetProvider || "local";
      $("#ai-url").value = config.url;
      $("#ai-temperature").value = config.temperature;
      $("#ai-talk").checked = config.talk;
      $("#ai-bust").checked = config.bust;
      for (const [id, field] of fields) field.value = config.models[id] || "";
      detected = config.defaultModel;
      verified = signature(read());
      if (!config.enabled) verified.local = null;
      if (!config.routerEnabled) verified.remote = null;
      statusText("");
      status.textContent = "";
      render();
      update();
      showLibrary(true);
      dialog.showModal();
    };
    $("#ai-close").onclick = () => dialog.close();
    dialog.onclose = () => { generation++; ai.cancel(); testing = false; keyInput.value = ""; verified = {}; };
    form.oninput = () => {
      if (testing) { generation++; ai.cancel(); testing = false; }
      update();
      statusText(save.disabled ? "Test connections before saving." : "");
    };
    test.onclick = async () => {
      if (!form.reportValidity()) return;
      const attempt = ++generation, options = read(), token = keyInput.value.trim();
      verified = {};
      testing = true;
      statusText("Testing a sample move…");
      update();
      try {
        const connected = [];
        if (options.enabled) {
          const ids = await ai.test(options);
          if (attempt !== generation) return;
          $("#ai-options").replaceChildren(...ids.map(value => el("option", { value })));
          detected = ids[0];
          connected.push("Local AI · " + detected);
        }
        if (options.routerEnabled) {
          await ai.test({ ...options, provider: "openrouter", routerKey: token });
          if (attempt !== generation) return;
          connected.push("OpenRouter · " + options.routerModel);
        }
        verified = signature(options);
        if (!options.enabled) verified.local = null;
        if (!options.routerEnabled) verified.remote = null;
        statusText("Connected · " + connected.join(", "));
      } catch (error) {
        if (attempt === generation) statusText(error.message + ". Check the connection and structured JSON support.", true);
      } finally {
        if (attempt === generation) { testing = false; update(); }
      }
    };
    form.onsubmit = e => {
      e.preventDefault();
      if (save.disabled) return;
      const next = read();
      if ((next.enabled || next.routerEnabled) && !checked(next)) return;
      try {
        key = next.routerEnabled ? keyInput.value.trim() : "";
        if (key) sessionStorage.setItem(apiKey, key);
        else sessionStorage.removeItem(apiKey);
        persist({ ...next, defaultModel: detected });
        dialog.close();
      } catch { statusText("Could not save settings. Check browser storage.", true); }
    };
  };
})();
