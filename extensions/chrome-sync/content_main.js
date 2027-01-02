(() => {
  if (window.__veinTradeMainLoaded) return;
  window.__veinTradeMainLoaded = true;

  const FUZZY_PREFIX = "~";
  const STAT_GROUP_NAMES = new Set(["And", "Not", "If", "Count"]);
  const DUPLICATE_SVG =
    '<svg viewBox="0 0 18 18" width="14" height="14"><rect x="6.75" y="1.75" width="9.5" height="9.5" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="1" y="6" width="11" height="11" fill="currentColor"/></svg>';
  const PIN_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 1 1 0 0 0 0-2H8a1 1 0 0 0 0 2 1 1 0 0 1 1 1z"/></svg>';
  const PIN_OFF_SVG =
    '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M2 2l20 20"/><path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11"/></svg>';

  const STAT_MAP = {
    life: "total_life",
    cold: "total_cold_resistance",
    fire: "total_fire_resistance",
    light: "total_lightning_resistance",
    chaos: "total_chaos_resistance",
    explicit_life: "3299347043",
    explicit_cold: "4220027924",
    explicit_fire: "3372524247",
    explicit_light: "1671376347",
    explicit_chaos: "2923486259",
    explicit_inc_phy_dmg: "1509134228",
    explicit_add_phy_local: "1940865751",
    explicit_add_fire_local: "709508406",
    explicit_add_cold_local: "1037193709",
    explicit_add_light_local: "3336890334",
    explicit_add_chaos_local: "2223678961",
    explicit_inc_attack_speed_local: "210067635",
    explicit_inc_crit_chance: "2375316951",
    explicit_global_crit_mult: "3556824919",
    explicit_inc_spell_dmg: "2974417149",
    explicit_inc_fire_spell_dmg: "3962278098",
    explicit_inc_cold_spell_dmg: "3291658075",
    explicit_inc_light_spell_dmg: "2231156303",
    explicit_add_fire_spell_dmg: "1133016593",
    explicit_add_cold_spell_dmg: "2469416729",
    explicit_add_light_spell_dmg: "2831165374",
    explicit_level_all_spells: "124131830",
    explicit_level_all_fire_spells: "591105508",
    explicit_level_all_cold_spells: "2254480358",
    explicit_level_all_light_spells: "1545858329",
    explicit_level_all_physical_spells: "4226189338",
    explicit_level_all_chaos_spells: "2891184298",
    explicit_inc_cast_speed: "737908626",
    explicit_gain_extra_fire_damage: "3015669065",
    explicit_gain_extra_cold_damage: "2505884597",
    explicit_gain_extra_light_damage: "3278136794",
  };

  const QUICK_PRESETS = [
    { name: "Pseudo Res/Life", types: ["life", "cold", "fire", "light", "chaos"], prefix: "pseudo.pseudo_" },
    { name: "Explicit Res/Life", types: ["explicit_life", "explicit_cold", "explicit_fire", "explicit_light", "explicit_chaos"], prefix: "explicit.stat_" },
    { name: "Attack Weapon", types: ["explicit_inc_phy_dmg", "explicit_add_phy_local", "explicit_add_fire_local", "explicit_add_cold_local", "explicit_add_light_local", "explicit_inc_attack_speed_local", "explicit_inc_crit_chance", "explicit_global_crit_mult"], prefix: "explicit.stat_" },
    { name: "Spell Weapon", types: ["explicit_inc_spell_dmg", "explicit_gain_extra_fire_damage", "explicit_gain_extra_cold_damage", "explicit_gain_extra_light_damage", "explicit_level_all_spells", "explicit_inc_cast_speed", "explicit_global_crit_mult"], prefix: "explicit.stat_" },
  ];

  const BUYOUT_TITLES = ["Buyout Price", "Preço de Compra", "Цена выкупа", "ราคาขายทันที", "Preis", "Directe", "Precio de compra", "バイアウト価格", "즉시 구매 가격", "直購價", "直购价"];
  const CURRENCY_LABELS = {
    "Chaos Orb": ["Chaos Orb", "Orbe do Caos", "Сфера хаоса", "Chaossphäre", "Orbe du chaos", "Orbe de caos", "カオスオーブ", "카오스 오브", "混沌石"],
    "Exalted Orb": ["Exalted Orb", "Orbe Exaltado", "Сфера возвышения", "Erhabene Sphäre", "Orbe exalté", "高貴なオーブ", "엑잘티드 오브", "崇高石"],
    "Divine Orb": ["Divine Orb", "Orbe Divino", "Божественная сфера", "Göttliche Sphäre", "Orbe divin", "神のオーブ", "신성한 오브", "神聖石"],
    "Exalted Orb Equivalent": ["Exalted Orb Equivalent", "Equivalente a Orbe Exaltado", "Эквивалент сфер возвышения", "Erhabene Sphäre Äquivalent", "Équivalent en orbes exaltés", "與崇高石等值", "与崇高石等值"],
  };

  const MAGEBLOOD_NOTES = {
    amethyst: "+45% to Chaos Resistance",
    basalt: "150% increased Armour",
    bismuth: "+45% to all Elemental Resistances",
    diamond: "75% increased Critical Hit Chance",
    gold: "45% increased Rarity of Items found",
    granite: "+2000 to Armour",
    jade: "+2000 to Evasion Rating",
    quicksilver: "30% increased Movement Speed",
    ruby: "+60% Fire Res · +5% Max Fire Res",
    sapphire: "+60% Cold Res · +5% Max Cold Res",
    silver: "30% increased Skill Speed",
    stibnite: "150% increased Evasion Rating",
    sulphur: "60% increased Damage (Consecrated Ground)",
    topaz: "+60% Lightning Res · +5% Max Lightning Res",
  };

  const FALLBACK_ICONS = {
    "chaos-orb": "https://web.poecdn.com/image/Art/2DItems/Currency/CurrencyRerollRare.png?scale=1&w=1&h=1",
    "divine-orb": "https://web.poecdn.com/image/Art/2DItems/Currency/CurrencyModValues.png?scale=1&w=1&h=1",
  };

  let settings = {
    show_quick_filters: true,
    quick_filters_placement: "Page",
    auto_fuzzy: true,
    filter_plus_controls: true,
    equivalent_pricing: true,
    highlight_active_stats: true,
    finer_filters: true,
    socket_warnings: true,
    coe_copy: true,
    coe_include_desecrated: false,
    poe2_copy: true,
    wiki_links: true,
    mageblood_legacy: true,
    show_pinned_items: true,
  };
  let pinnedIds = new Set();
  const selectedMergeGroups = new Set();
  const pendingCoe = new Map();
  let reqSeq = 1;
  let toastTimer = null;
  let refreshTimer = null;
  let obs = null;

  const getNonce = () => document.documentElement.getAttribute("data-vein-nonce") || "";
  const isPoe2 = () => {
    const h = window.location.hostname.toLowerCase();
    const p = window.location.pathname.toLowerCase();
    return (
      h === "pathofexile2.com" ||
      h.endsWith(".pathofexile2.com") ||
      h === "poe2.kakaogames.com" ||
      p.includes("/trade2") ||
      p.includes("/poe2")
    );
  };

  function emit(type, detail = {}) {
    const nonce = getNonce();
    if (!nonce) return;
    document.dispatchEvent(
      new CustomEvent("vein-ext-from-main", {
        detail: JSON.stringify({ nonce, type, ...detail }),
      }),
    );
  }

  function showToast(message, isError = false) {
    let el = document.querySelector(".vein-toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "vein-toast";
      document.body.appendChild(el);
    }
    el.textContent = message;
    el.classList.toggle("error", isError);
    el.classList.remove("visible");
    void el.offsetWidth;
    el.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("visible"), 2600);
  }

  function copySync(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.cssText = "position:fixed;top:-9999px;opacity:0;";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }

  function copyItemForPob(row) {
    const popup = row.querySelector(".item-popup");
    const sel = window.getSelection();
    if (!popup || !sel) return false;
    const hideSel = ".vein-finer-btns, .vein-socket-warn, .vein-mb-note, .vein-row-actions, .vein-pin-btn";
    const nodes = Array.from(popup.querySelectorAll(hideSel)).map((el) => ({
      el,
      d: el.style.getPropertyValue("display"),
      p: el.style.getPropertyPriority("display"),
    }));
    let ok = false;
    try {
      nodes.forEach(({ el }) => el.style.setProperty("display", "none", "important"));
      const range = document.createRange();
      range.selectNodeContents(popup);
      sel.removeAllRanges();
      sel.addRange(range);
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    } finally {
      sel.removeAllRanges();
      nodes.forEach(({ el, d, p }) => {
        if (d) el.style.setProperty("display", d, p);
        else el.style.removeProperty("display");
      });
    }
    return ok;
  }

  // Vue store accessors (supports Vue 2 window.app and Vue 3 pathofexile2.com #app).
  const getStore = () =>
    window.app?.$store ||
    document.querySelector("#app")?.__vue_app__?.config?.globalProperties?.$store ||
    null;
  const statsState = () => getStore()?.state?.persistent?.stats;
  const finder = (vm, tag) => Boolean(vm?.$vnode?.tag?.includes?.(tag));
  const findVue = (tags) => tags.reduce((acc, t) => acc?.$children?.find((c) => finder(c, t)), window.app);
  const getStatFilterVms = (type) => {
    const panel = findVue(["item-search-panel", "item-filter-panel"]);
    return (panel?.$children || []).filter(
      (c) => finder(c, "stat-filter-group") && (!type || c.group?.type === type),
    );
  };
  const scheduleNextTickRefresh = () => {
    if (window.app?.$nextTick) window.app.$nextTick(scheduleRefresh);
    else setTimeout(scheduleRefresh, 50);
  };
  const triggerSearch = () => {
    const panel = findVue(["item-results-panel"]);
    if (panel?.search) {
      panel.search();
      return;
    }
    const btn = document.querySelector(".search-btn, button.search-btn");
    if (btn) btn.click();
  };

  function commitStore(type, payload) {
    try {
      const store = getStore();
      if (!store?.commit) return false;
      store.commit(type, payload);
      return true;
    } catch {
      return false;
    }
  }

  function scrapeSmartTitle() {
    const input = document.querySelector(".search-bar input.multiselect__input, .search-advanced-pane input.multiselect__input");
    const raw = (input?.value || "").replace(/^~/, "").trim();
    if (raw) {
      emit("smart-title", { title: raw.slice(0, 60) });
      return;
    }
    const sel = document.querySelector(".search-bar .multiselect__single");
    const single = (sel?.textContent || "").trim();
    if (single && single.toLowerCase() !== "any") {
      emit("smart-title", { title: single.slice(0, 60) });
    }
  }

  // ── Auto-fuzzy "~" (respects IME, delete, leading spaces) ──
  const prefixingInputs = new WeakSet();
  function attachFuzzy() {
    document.addEventListener("input", (e) => {
      if (!settings.auto_fuzzy || e.isComposing) return;
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (!target.closest(".multiselect") || !target.classList.contains("multiselect__input")) return;
      const val = target.value || "";
      if (!val || val.startsWith(FUZZY_PREFIX) || val.startsWith(" ")) return;
      if (e.inputType?.startsWith("delete")) return;
      if (prefixingInputs.has(target)) return;
      prefixingInputs.add(target);
      try {
        if (typeof target.setRangeText === "function") {
          target.setRangeText(FUZZY_PREFIX, 0, 0, "preserve");
        } else {
          const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
          desc?.set?.call(target, `${FUZZY_PREFIX}${val}`);
        }
        target.dispatchEvent(new Event("input", { bubbles: true }));
      } finally {
        queueMicrotask(() => prefixingInputs.delete(target));
      }
    }, true);
  }

  // ── Filter Plus: Duplicate & Merge Groups ──
  function groupTitle(titleEl) {
    const node = Array.from(titleEl.childNodes).find((n) => n.nodeType === 3 && n.textContent.trim());
    const raw = (node ? node.textContent : titleEl.textContent).trim();
    const label = raw.split(/[.\n]/)[0].trim();
    return label.includes("Count each stat") ? "Count" : label;
  }

  function isStatGroup(title) {
    return title.includes("Stat Filters") || title.includes("Weighted Sum") || STAT_GROUP_NAMES.has(title);
  }

  function findStatGroups() {
    const groups = [];
    document.querySelectorAll(".filter-group").forEach((el) => {
      const titleEl = el.querySelector(".filter-title-clickable, .filter-title");
      if (!titleEl || !isStatGroup(groupTitle(titleEl))) return;
      const editBtn = el.querySelector(".edit-btn:not(.vein-duplicate-btn)");
      groups.push({ element: el, editBtn });
    });
    return groups;
  }

  function duplicateStatGroup(el) {
    const stats = statsState();
    if (!Array.isArray(stats) || !el) return showToast("Duplicate failed: store unavailable.", true);
    const idx = findStatGroups().findIndex((g) => g.element === el);
    if (idx < 0 || idx >= stats.length) return showToast("Duplicate failed: index out of range.", true);
    try {
      const clone = JSON.parse(JSON.stringify(stats[idx]));
      if (!clone.filters) clone.filters = [];
      if (commitStore("pushStatGroup", clone)) {
        scheduleNextTickRefresh();
        showToast("Filter group duplicated.");
      }
    } catch {
      showToast("Duplicate failed.", true);
    }
  }

  function mergeSelectedGroups() {
    const stats = statsState();
    if (!Array.isArray(stats)) return showToast("Merge failed: store unavailable.", true);
    const selected = [];
    stats.forEach((g, idx) => {
      if (selectedMergeGroups.has(g)) selected.push(idx);
    });
    if (selected.length < 2) return showToast("Select at least two filter groups to merge.", true);
    const [top, ...rest] = selected;
    try {
      const extraFilters = [];
      for (const idx of rest) {
        for (const f of stats[idx].filters || []) extraFilters.push(JSON.parse(JSON.stringify(f)));
      }
      selected.forEach((idx) => selectedMergeGroups.delete(stats[idx]));
      // Use Vuex mutations so pathofexile2.com (strict: true) never throws.
      for (const f of extraFilters) {
        commitStore("setStatFilter", { group: top, value: f });
      }
      rest.sort((a, b) => b - a).forEach((idx) => commitStore("removeStatGroup", { group: idx }));
      scheduleNextTickRefresh();
      showToast(`Merged ${selected.length} filter groups.`);
    } catch {
      showToast("Merge failed.", true);
    }
  }

  function installFilterPlus() {
    if (!settings.filter_plus_controls) {
      document.querySelectorAll(".vein-duplicate-btn, .vein-merge-checkbox, .vein-merge-btn").forEach((n) => n.remove());
      return;
    }
    const stats = statsState();
    findStatGroups().forEach((group, idx) => {
      if (!group.editBtn) return;
      if (!group.element.querySelector(".vein-duplicate-btn")) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `${group.editBtn.className} vein-duplicate-btn`;
        btn.title = "Duplicate Filter Group (Vein)";
        btn.innerHTML = DUPLICATE_SVG;
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          duplicateStatGroup(btn.closest(".filter-group"));
        });
        group.editBtn.parentNode.insertBefore(btn, group.editBtn.nextSibling);
      }
      let cb = group.element.querySelector(".vein-merge-checkbox");
      if (!cb) {
        cb = document.createElement("input");
        cb.type = "checkbox";
        cb.className = "vein-merge-checkbox";
        cb.title = "Select group to merge (Vein)";
        cb.addEventListener("click", (e) => e.stopPropagation());
        cb.addEventListener("change", () => {
          const el = cb.closest(".filter-group");
          const i = findStatGroups().findIndex((g) => g.element === el);
          const liveStats = statsState();
          const obj = i >= 0 && Array.isArray(liveStats) ? liveStats[i] : null;
          if (!obj) { cb.checked = false; return; }
          if (cb.checked) selectedMergeGroups.add(obj);
          else selectedMergeGroups.delete(obj);
        });
        group.editBtn.parentNode.appendChild(cb);
      }
      cb.checked = Boolean(Array.isArray(stats) && stats[idx] && selectedMergeGroups.has(stats[idx]));
    });

    document.querySelectorAll(".controls-right").forEach((controls) => {
      if (controls.querySelector(".vein-merge-btn")) return;
      const clearBtn = controls.querySelector(".clear-btn");
      if (!clearBtn) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn vein-merge-btn";
      btn.textContent = "Merge Filters";
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        mergeSelectedGroups();
      });
      controls.insertBefore(btn, clearBtn);
    });
  }

  // ── Quick Filter Presets & Buyout Currency ──
  function applyPreset(action, typesRaw, prefixRaw) {
    const more = action === "global-plus";
    const keys = (Array.isArray(typesRaw) ? typesRaw : String(typesRaw || "").split(",")).filter(Boolean);
    const prefix = prefixRaw || "pseudo.pseudo_";
    const andGroup = getStatFilterVms("and").find((g) => g.index === 0);
    const stats = statsState();
    const storeAndIdx = !andGroup && Array.isArray(stats) ? stats.findIndex((g) => g?.type === "and") : -1;
    const storeAndGroup = storeAndIdx >= 0 ? stats[storeAndIdx] : null;
    let dirty = false;
    keys.forEach((k) => {
      const id = `${prefix}${STAT_MAP[k] || k}`;
      if (andGroup) {
        const cur = andGroup.filters?.find((f) => f.id === id);
        if (cur) {
          const idx = andGroup.filters.indexOf(cur);
          const curMin = andGroup.state?.filters?.[idx]?.value?.min || 0;
          if (curMin || more) andGroup.updateFilter?.(idx, { min: curMin + (more ? 10 : -10) });
          else andGroup.removeFilter?.(idx);
          dirty = true;
        } else if (more) {
          if (andGroup.selectFilter) andGroup.selectFilter({ id, value: {}, disabled: false });
          else commitStore("pushStatGroup", { type: "and", filters: [{ id, value: {}, disabled: false }] });
          dirty = true;
        }
      } else if (storeAndGroup) {
        const idx = (storeAndGroup.filters || []).findIndex((f) => f?.id === id);
        if (idx >= 0) {
          const existing = storeAndGroup.filters[idx];
          const curMin = existing?.value?.min || 0;
          if (curMin || more) {
            const nextVal = { ...(existing.value || {}), min: curMin + (more ? 10 : -10) };
            commitStore("setStatFilter", {
              group: storeAndIdx,
              index: idx,
              value: { ...existing, value: nextVal },
            });
          } else {
            commitStore("removeStatFilter", { group: storeAndIdx, index: idx });
          }
          dirty = true;
        } else if (more) {
          commitStore("setStatFilter", {
            group: storeAndIdx,
            value: { id, value: {}, disabled: false },
          });
          dirty = true;
        }
      } else if (more) {
        commitStore("pushStatGroup", { type: "and", filters: [{ id, value: {}, disabled: false }] });
        dirty = true;
      }
    });
    if (dirty) {
      if (window.app?.save) window.app.save(true);
      else triggerSearch();
    }
  }

  function setBuyoutPreset(currency) {
    const filters = Array.from(document.querySelectorAll(".filter.filter-property"));
    const byTitle = filters.find((f) =>
      BUYOUT_TITLES.includes((f.querySelector(".filter-title")?.textContent || "").replace(/\s+/g, " ").trim()),
    );
    const row = byTitle || filters.find((f) =>
      f.querySelector(".multiselect input.multiselect__input") &&
      f.querySelectorAll("input.minmax, input[placeholder]").length >= 2,
    );
    const ms = row?.querySelector(".multiselect");
    const input = ms?.querySelector("input.multiselect__input");
    if (!ms || !input) return;
    const names = CURRENCY_LABELS[currency] || [currency];
    input.focus();
    input.click();
    const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    desc?.set?.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    let tries = 0;
    const pick = () => {
      const opts = Array.from(ms.querySelectorAll(".multiselect__option"));
      const labels = opts.map((o) => (o.textContent || "").replace(/\s+/g, " ").trim());
      let idx = labels.findIndex((l) => names.includes(l));
      if (idx === -1) idx = labels.findIndex((l) => names.some((n) => l.includes(n)));
      if (idx >= 0) {
        opts[idx].dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return;
      }
      if (tries++ < 8) setTimeout(pick, 30);
    };
    setTimeout(pick, 0);
  }

  function installQuickFilters() {
    const pane = document.querySelector(".search-advanced-pane.brown");
    const existing = pane?.querySelector(".vein-quick-presets");
    if (!pane || !settings.show_quick_filters || settings.quick_filters_placement !== "Page" || window.location.pathname.includes("/exchange/")) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const box = document.createElement("div");
    box.className = "vein-quick-presets";
    const hdr = document.createElement("div");
    hdr.className = "vein-qp-title";
    hdr.textContent = "VEIN QUICK PRESETS";
    box.appendChild(hdr);
    QUICK_PRESETS.forEach((pr) => {
      const row = document.createElement("div");
      row.className = "vein-qp-row";
      const lbl = document.createElement("span");
      lbl.textContent = pr.name;
      const btns = document.createElement("span");
      btns.className = "vein-qp-btns";
      const minus = document.createElement("button");
      minus.type = "button";
      minus.className = "vein-qp-btn minus";
      minus.textContent = "−";
      minus.addEventListener("click", () => applyPreset("global-minus", pr.types, pr.prefix));
      const plus = document.createElement("button");
      plus.type = "button";
      plus.className = "vein-qp-btn plus";
      plus.textContent = "+";
      plus.addEventListener("click", () => applyPreset("global-plus", pr.types, pr.prefix));
      btns.append(minus, plus);
      row.append(lbl, btns);
      box.appendChild(row);
    });
    const curRow = document.createElement("div");
    curRow.className = "vein-qp-row";
    const curLbl = document.createElement("span");
    curLbl.textContent = "Buyout";
    const curBtns = document.createElement("span");
    curBtns.className = "vein-qp-btns";
    [["Ex", "Exalted Orb"], ["Div", "Divine Orb"], ["Chaos", "Chaos Orb"]].forEach(([short, full]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "vein-qp-btn gold";
      b.textContent = short;
      b.addEventListener("click", () => setBuyoutPreset(full));
      curBtns.appendChild(b);
    });
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "vein-qp-btn minus";
    clr.textContent = "Clear";
    clr.addEventListener("click", () => setBuyoutPreset("Exalted Orb Equivalent"));
    curBtns.appendChild(clr);
    curRow.append(curLbl, curBtns);
    box.appendChild(curRow);
    const expanded = pane.querySelector(".filter-group.expanded");
    pane.insertBefore(box, expanded || pane.firstChild);
  }

  // ── Finer Filters, Active Stat Highlight & Mageblood Legacy ──
  function activeStatIds() {
    const ids = new Set();
    const stats = statsState();
    if (Array.isArray(stats)) {
      stats.forEach((g) => (g?.filters || []).forEach((f) => f?.id && ids.add(f.id)));
      return ids;
    }
    getStatFilterVms().forEach((g) => (g.filters || []).forEach((f) => f?.id && ids.add(f.id)));
    return ids;
  }

  function addFilterStat(statId, type) {
    const live = getStatFilterVms(type).find((g) => g.index !== 0);
    if (live?.selectFilter) {
      live.selectFilter({ id: statId, value: {}, disabled: false });
    } else {
      const stats = statsState();
      const targetIdx = Array.isArray(stats) ? stats.findIndex((g, i) => g?.type === type && i !== 0) : -1;
      if (targetIdx >= 0) {
        commitStore("setStatFilter", { group: targetIdx, value: { id: statId, value: {}, disabled: false } });
      } else {
        commitStore("pushStatGroup", { type, filters: [{ id: statId, value: {}, disabled: false }] });
      }
    }
    window.app?.save?.(true);
    triggerSearch();
  }

  function decorateMods(activeIds) {
    document.querySelectorAll(".item-popup__content .item-mod, .itemBoxContent > .content > div").forEach((mod) => {
      const sEl = mod.querySelector(".lc.s");
      const rawField = sEl?.getAttribute("data-field") || "";
      const hash = rawField.startsWith("stat.") ? rawField.slice(5) : "";
      if (!hash) return;
      mod.classList.toggle("vein-finer-filtered", Boolean(settings.highlight_active_stats && activeIds.has(hash)));
      if (settings.finer_filters && !mod.querySelector(".vein-finer-btns")) {
        const wrap = document.createElement("span");
        wrap.className = "vein-finer-btns";
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "vein-finer-btn rm";
        rm.textContent = "−";
        rm.title = "Exclude this stat (NOT)";
        rm.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); addFilterStat(hash, "not"); });
        const ad = document.createElement("button");
        ad.type = "button";
        ad.className = "vein-finer-btn add";
        ad.textContent = "+";
        ad.title = "Add this stat (AND)";
        ad.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); addFilterStat(hash, "and"); });
        wrap.append(rm, ad);
        (mod.querySelector(".lc.r") || mod).appendChild(wrap);
      }
      if (settings.mageblood_legacy && !mod.querySelector(".vein-mb-note")) {
        const m = (mod.textContent || "").match(/Legacy of\s+([A-Za-z]+)/i);
        const note = m && MAGEBLOOD_NOTES[m[1].toLowerCase()];
        if (note) {
          const span = document.createElement("span");
          span.className = "vein-mb-note";
          span.textContent = `(${note})`;
          mod.appendChild(span);
        }
      }
    });
  }

  function extractPrice(row) {
    const container = row.querySelector('[data-field="price"], .price');
    if (!container) return null;
    const text = (container.textContent || "").replace(/\s+/g, " ").replace(/^(?:asking\s+)?price\s*/i, "").trim();
    const num = text.match(/[0-9]+(?:\.[0-9]+)?/);
    const img = container.querySelector("img[src]");
    const imgAlt = img?.alt?.trim() || "";
    const cur = imgAlt && !/currency/i.test(imgAlt)
      ? imgAlt
      : (num ? text.slice(num.index + num[0].length).replace(/^x\s*/i, "").trim() : "");
    return {
      container,
      amount: num ? parseFloat(num[0]) : NaN,
      amountStr: num ? num[0] : "",
      currency: cur,
      iconUrl: img?.src || "",
      label: text.slice(0, 28),
    };
  }

  function scrapePinnedItem(row, rowId, title, price, seller) {
    const popup = row.querySelector(".item-popup");
    const isUnique = Boolean(row.querySelector(".item-popup--unique, .item-popup__header--unique"));
    const isRare = Boolean(row.querySelector(".item-popup--rare, .item-popup__header--rare"));
    const baseType = (row.querySelector(".item-popup__header-line:nth-child(2), .typeLine")?.textContent || "").trim();
    const ilvlText = row.querySelector('[data-field="ilvl"], .itemLevel')?.textContent || "";
    const ilvl = (ilvlText.match(/\d+/) || [""])[0];
    const iconUrl = row.querySelector(".item-icon img, .iconContainer img")?.src || "";
    const mods = Array.from((popup || row).querySelectorAll(".item-mod, .explicitMod, .implicitMod"))
      .slice(0, 8)
      .map((n) => (n.textContent || "").replace(/[−+]\s*$/, "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    return {
      row_id: rowId,
      title: title.slice(0, 64),
      base_type: baseType !== title ? baseType.slice(0, 48) : "",
      rarity: isUnique ? "unique" : isRare ? "rare" : "magic",
      ilvl,
      icon_url: iconUrl,
      mods,
      price_amount: price?.amountStr || "",
      price_currency: price?.currency || "",
      price_icon_url: price?.iconUrl || "",
      price_label: price?.label || "",
      eq_label: row.querySelector(".vein-eq-price")?.textContent || "",
      seller,
    };
  }

  function scrapeCoeItem(row) {
    const popup = row.querySelector(".item-popup");
    if (!popup) return null;
    const headerLines = Array.from(popup.querySelectorAll(".item-popup__header-line"))
      .map((n) => (n.textContent || "").trim())
      .filter(Boolean);
    const quality = (popup.querySelector('[data-field="quality"]')?.textContent || "").match(/\d+/)?.[0] || "";
    const itemLevel = (popup.querySelector('[data-field="ilvl"]')?.textContent || "").match(/\d+/)?.[0] || "";
    const mods = [];
    popup.querySelectorAll(".item-mod").forEach((m) => {
      const txt = (m.querySelector('[data-field^="stat."]')?.textContent || m.textContent || "").replace(/\s+/g, " ").trim();
      if (!txt) return;
      const isImp = m.classList.contains("item-mod--implicit");
      const isDes = m.classList.contains("item-mod--desecrated");
      mods.push({
        text: txt,
        kind: isImp ? "implicit" : isDes ? "desecrated" : "explicit",
        tier_label: (m.querySelector(".lc.l")?.textContent || "").trim(),
        fractured: m.classList.contains("item-mod--fractured"),
        crafted: m.classList.contains("item-mod--crafted"),
        desecrated: isDes,
      });
    });
    return {
      header_lines: headerLines,
      quality,
      item_level: itemLevel,
      corrupted: /\bcorrupted\b/i.test(popup.textContent || ""),
      include_desecrated: Boolean(settings.coe_include_desecrated),
      mods,
    };
  }

  function enhanceRows() {
    const rows = Array.from(document.querySelectorAll(".resultset > .row[data-id], .search-results .row[data-id]"));
    const priceBatch = [];
    const sellerMap = new Map();

    rows.forEach((row) => {
      const rowId = row.getAttribute("data-id") || "";
      if (!rowId) return;
      const title = (row.querySelector(".itemName .itemHeader, .item-popup__header-line, .itemName")?.textContent || "").replace(/\s+/g, " ").trim() || "Trade Item";
      const price = extractPrice(row);
      const seller = (row.querySelector("span.profile-link a, .profile-link a, .account-name")?.textContent || "").trim();

      if (price && settings.equivalent_pricing && Number.isFinite(price.amount) && price.currency) {
        priceBatch.push({ id: rowId, amount: price.amount, currency: price.currency });
      }

      if (settings.socket_warnings && !isPoe2() && !row.dataset.veinSocketChecked) {
        row.dataset.veinSocketChecked = "1";
        const ilvlText = row.querySelector('[data-field="ilvl"], .itemLevel')?.textContent || "";
        const ilvl = parseInt((ilvlText.match(/\d+/) || ["0"])[0], 10);
        const sockets = row.querySelectorAll(".sockets .socket").length;
        const isArmour = /armour|evasion|energy shield|body armour/i.test(row.textContent || "");
        if (ilvl > 0 && isArmour) emit("socket-warning", { rowId, ilvl, sockets, isArmour });
      }

      if (seller) {
        if (!sellerMap.has(seller)) sellerMap.set(seller, []);
        sellerMap.get(seller).push({
          row_id: rowId,
          title: title.slice(0, 48),
          price_amount: price?.amountStr || "",
          price_currency: price?.currency || "",
          currency_icon_url: price?.iconUrl || "",
          price_label: price?.label || "",
          eq_label: row.querySelector(".vein-eq-price")?.textContent || "",
          visited: false,
        });
      }

      if (settings.show_pinned_items) {
        const left = row.querySelector(".left") || row;
        let pinBtn = left.querySelector("button.vein-pin-btn");
        if (!pinBtn) {
          pinBtn = document.createElement("button");
          pinBtn.type = "button";
          pinBtn.className = "vein-pin-btn";
          pinBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            emit("toggle-pin", { item: scrapePinnedItem(row, rowId, title, price, seller) });
          });
          left.appendChild(pinBtn);
        }
        const pinned = pinnedIds.has(rowId);
        row.classList.toggle("vein-pinned", pinned);
        pinBtn.classList.toggle("active", pinned);
        pinBtn.innerHTML = pinned ? PIN_OFF_SVG : PIN_SVG;
        pinBtn.title = pinned ? "Unpin item" : "Pin item to Vein overlay";
      }

      let bar = row.querySelector(".vein-row-actions");
      if (!bar) {
        bar = document.createElement("div");
        bar.className = "vein-row-actions";

        if (settings.coe_copy) {
          const coeBtn = document.createElement("button");
          coeBtn.type = "button";
          coeBtn.className = "vein-act-btn";
          coeBtn.textContent = "CoE";
          coeBtn.title = "Copy for Craft of Exile";
          coeBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            const item = scrapeCoeItem(row);
            if (!item) return showToast("Could not read item mods.", true);
            const reqId = `coe_${reqSeq++}`;
            pendingCoe.set(reqId, true);
            emit("format-coe", { reqId, item });
          });
          bar.appendChild(coeBtn);
        }

        if (settings.poe2_copy) {
          const pobBtn = document.createElement("button");
          pobBtn.type = "button";
          pobBtn.className = "vein-act-btn";
          pobBtn.textContent = "PoB";
          pobBtn.title = "Copy clean item text for PoB";
          pobBtn.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            showToast(copyItemForPob(row) ? "Copied item for PoB." : "PoB copy failed.");
          });
          bar.appendChild(pobBtn);
        }

        if (settings.wiki_links && row.querySelector(".item-popup--unique, .item-popup__header--unique")) {
          const slug = encodeURIComponent(title.replace(/\s+/g, "_"));
          const wikiBase = isPoe2() ? "https://www.poe2wiki.net/wiki/" : "https://www.poewiki.net/wiki/";
          const dbBase = isPoe2() ? "https://poe2db.tw/us/" : "https://poedb.tw/us/";
          const wikiBtn = document.createElement("button");
          wikiBtn.type = "button";
          wikiBtn.className = "vein-act-btn";
          wikiBtn.textContent = "W";
          wikiBtn.title = "Open Wiki";
          wikiBtn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); emit("open-url", { url: `${wikiBase}${slug}` }); });
          const dbBtn = document.createElement("button");
          dbBtn.type = "button";
          dbBtn.className = "vein-act-btn";
          dbBtn.textContent = "P";
          dbBtn.title = isPoe2() ? "Open PoE2DB" : "Open PoEDB";
          dbBtn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); emit("open-url", { url: `${dbBase}${slug}` }); });
          bar.append(wikiBtn, dbBtn);
        }

        (row.querySelector(".left, .details") || row).appendChild(bar);
      }
    });

    if (priceBatch.length > 0) emit("convert-prices", { items: priceBatch });

    const groups = Array.from(sellerMap.entries())
      .map(([seller, items]) => ({ seller, collapsed: false, items }))
      .filter((g) => g.items.length >= 2)
      .sort((a, b) => b.items.length - a.items.length);
    emit("bulk-sellers", { groups });
  }

  function renderEquivalentBadge(row, result) {
    const priceEl = row?.querySelector('[data-field="price"], .price');
    if (!priceEl || !result) return;
    const parts = Array.isArray(result.parts) ? result.parts : [];
    const text = typeof result === "string" ? result : result.text || "";
    if (!text && parts.length === 0) return;

    let badge = priceEl.querySelector(".vein-eq-price");
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "vein-eq-price";
      priceEl.appendChild(badge);
    }
    badge.replaceChildren();
    if (parts.length === 0) {
      badge.textContent = text;
      return;
    }
    const lbl = document.createElement("span");
    lbl.className = "vein-eq-lbl";
    lbl.textContent = "eq:";
    badge.appendChild(lbl);
    parts.forEach((p, idx) => {
      if (idx > 0) {
        const sep = document.createElement("span");
        sep.className = "vein-eq-sep";
        sep.textContent = "=";
        badge.appendChild(sep);
      }
      const amt = document.createElement("span");
      amt.textContent = p.amount;
      badge.appendChild(amt);
      const src = p.icon_url || FALLBACK_ICONS[p.slug];
      if (src) {
        const img = document.createElement("img");
        img.className = "vein-eq-icon";
        img.src = src;
        img.alt = p.slug;
        badge.appendChild(img);
      }
    });
  }

  function refreshAll() {
    scrapeSmartTitle();
    installFilterPlus();
    installQuickFilters();
    decorateMods(activeStatIds());
    enhanceRows();
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refreshAll, 140);
  }

  function scrollToRow(rowId) {
    const row = document.querySelector(`.row[data-id="${CSS.escape(rowId)}"]`);
    if (!row) return showToast("Listing not visible on current page.", true);
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("vein-row-pulse");
    void row.offsetWidth;
    row.classList.add("vein-row-pulse");
    setTimeout(() => row.classList.remove("vein-row-pulse"), 2200);
  }

  document.addEventListener("vein-ext-to-main", (event) => {
    let msg = null;
    try { msg = JSON.parse(event.detail || "{}"); } catch { return; }
    const nonce = getNonce();
    if (!msg || (nonce && msg.nonce !== nonce)) return;

    switch (msg.type) {
      case "settings":
        settings = { ...settings, ...(msg.settings || {}) };
        scheduleRefresh();
        break;
      case "rates":
      case "context":
        scheduleRefresh();
        break;
      case "sync-pins":
        pinnedIds = new Set(msg.rowIds || []);
        scheduleRefresh();
        break;
      case "price-equivalents": {
        const map = msg.results || {};
        Object.entries(map).forEach(([rowId, res]) => {
          const row = document.querySelector(`.row[data-id="${CSS.escape(rowId)}"]`);
          if (row) renderEquivalentBadge(row, res);
        });
        break;
      }
      case "socket-warning-result": {
        if (!msg.warning || !msg.rowId) return;
        const row = document.querySelector(`.row[data-id="${CSS.escape(msg.rowId)}"]`);
        if (!row || row.querySelector(".vein-socket-warn")) return;
        const badge = document.createElement("span");
        badge.className = "vein-socket-warn";
        badge.textContent = msg.warning;
        (row.querySelector(".item-popup__header, .itemName") || row).appendChild(badge);
        break;
      }
      case "coe-result": {
        if (!pendingCoe.has(msg.reqId)) return;
        pendingCoe.delete(msg.reqId);
        const res = msg.result;
        if (res?.supported && res.text && copySync(res.text)) {
          showToast("Copied item for Craft of Exile.");
        } else {
          showToast(res?.reason || "Craft of Exile copy failed.", true);
        }
        break;
      }
      case "scroll_to_row":
        scrollToRow(msg.row_id || "");
        break;
      case "direct_buy_row": {
        const row = document.querySelector(`.row[data-id="${CSS.escape(msg.row_id || "")}"]`);
        const btn = row?.querySelector("button.direct-btn, .direct-btn, button.btn.direct-btn");
        if (btn) btn.click();
        else scrollToRow(msg.row_id || "");
        break;
      }
      case "apply_preset":
        applyPreset(msg.preset_action, msg.preset_types, msg.preset_prefix);
        break;
      case "set_buyout_preset":
        setBuyoutPreset(msg.currency || "Divine Orb");
        break;
      case "clear_buyout":
        setBuyoutPreset("Exalted Orb Equivalent");
        break;
      case "merge_filters":
        mergeSelectedGroups();
        break;
      case "refresh_bulk_sellers":
      case "refresh-bulk":
        enhanceRows();
        break;
      default:
        break;
    }
  });

  // Hook SPA navigation for instant History & active bookmark updates.
  const origPush = history.pushState;
  const origReplace = history.replaceState;
  history.pushState = function (...args) {
    const res = origPush.apply(this, args);
    emit("url-changed");
    scheduleRefresh();
    return res;
  };
  history.replaceState = function (...args) {
    const res = origReplace.apply(this, args);
    emit("url-changed");
    scheduleRefresh();
    return res;
  };
  window.addEventListener("popstate", () => {
    emit("url-changed");
    scheduleRefresh();
  });

  attachFuzzy();

  obs = new MutationObserver(() => scheduleRefresh());
  obs.observe(document.documentElement, { childList: true, subtree: true });

  // Wait briefly if content_isolated hasn't written data-vein-nonce yet (never exit early!).
  let handshaked = false;
  function tryHandshake() {
    if (handshaked || !getNonce()) return;
    handshaked = true;
    emit("main-ready");
    scheduleRefresh();
  }
  tryHandshake();
  if (!handshaked) {
    const nonceObs = new MutationObserver(() => {
      tryHandshake();
      if (handshaked) nonceObs.disconnect();
    });
    nonceObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-vein-nonce"] });
  }
})();
