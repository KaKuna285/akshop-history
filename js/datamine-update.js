// /datamine/update/?id=<update id>: one game-data update as readable
// notes -- new operators, skins, banners, events, enemies, items and balance
// changes -- from the summary.json akgcc-extra-data/datamine_summary.py
// writes, with art matched by file name from the image list of the client
// update released at the same time, plus optional hand-written notes from
// datamine/notes/<id>.md.
(function () {
  const { el } = Datamine;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  // A data update and its client (image) update land within hours of each
  // other; anything further apart than this isn't the same patch.
  const MEDIA_MATCH_DAYS = 4;

  const PROFESSIONS = {
    PIONEER: "Vanguard",
    WARRIOR: "Guard",
    TANK: "Defender",
    SNIPER: "Sniper",
    CASTER: "Caster",
    MEDIC: "Medic",
    SUPPORT: "Supporter",
    SPECIAL: "Specialist",
  };

  let updates = [];
  let mediaIndex = null; // {sha, byName: Map(lowercase basename -> [path])}

  // --- helpers ---------------------------------------------------------------

  function fmtTime(seconds) {
    if (!seconds) return "?";
    return new Date(seconds * 1000).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function stars(n) {
    return typeof n === "number" ? "★".repeat(n) : "";
  }

  // The first new image of that file name (no extension), preferring paths
  // that contain one of `folders`, as a pinned /mirror/ URL; or null.
  function findImage(name, folders = []) {
    if (!mediaIndex || !name) return null;
    const paths = mediaIndex.byName.get(String(name).toLowerCase());
    if (!paths) return null;
    const best = folders.map((f) => paths.find((p) => p.includes(f))).find(Boolean) || paths[0];
    return { url: Datamine.mediaUrl(mediaIndex.sha, best), path: best };
  }

  function imagesInFolder(folder) {
    if (!mediaIndex) return [];
    const f = folder.toLowerCase();
    return mediaIndex.all.filter((p) => p.toLowerCase().includes(`/${f}/`)).map((p) => ({ url: Datamine.mediaUrl(mediaIndex.sha, p), path: p }));
  }

  function thumb(img, cls = "dmArt") {
    if (!img) return el("div", { class: `${cls} dmNoArt` });
    const node = el("img", { class: cls, src: img.url, alt: "", loading: "lazy", decoding: "async" });
    node.addEventListener("click", () => openLightbox(img.url, img.path));
    node.addEventListener("error", () => node.replaceWith(el("div", { class: `${cls} dmNoArt` })), { once: true });
    return node;
  }

  function section(title, count, body) {
    return el("section", { class: "dmSectionBlock" }, el("h2", { text: `${title} (${count})` }), body);
  }

  function cardList(items, build) {
    const box = el("div", { class: "dmCards" });
    for (const item of items) box.append(build(item));
    return box;
  }

  // --- sections ------------------------------------------------------------------

  function renderOperators(list) {
    return cardList(list, (o) =>
      el(
        "div",
        { class: "dmEntry" },
        thumb(findImage(o.id, ["charavatars"]), "dmIcon"),
        el(
          "div",
          {},
          // The operator pages only know EN operators; CN shows the name
          // with its English appellation instead.
          Datamine.SERVER === "en"
            ? el("a", { class: "dmEntryTitle", href: `/operator/?id=${encodeURIComponent(o.id)}`, text: o.name || o.id })
            : el("span", { class: "dmEntryTitle", text: [o.name || o.id, o.appellation].filter(Boolean).join(" · ") }),
          el("div", { class: "dmStars", text: stars(o.rarity) }),
          el("div", { class: "dmMuted", text: [PROFESSIONS[o.profession] || o.profession, o.subProfessionId].filter(Boolean).join(" · ") }),
          o.itemUsage ? el("div", { class: "dmBlurb", text: o.itemUsage }) : "",
        ),
      ),
    );
  }

  function renderSkins(list) {
    const named = list.filter((s) => !s.isDefault);
    const defaults = list.filter((s) => s.isDefault);
    const box = el("div", {});
    const card = (s) =>
      el(
        "div",
        { class: "dmEntry dmEntryTall" },
        thumb(findImage(s.portraitId, ["arts/characters/"]) || findImage(s.portraitId, ["charportraits"]), "dmArtTall"),
        el(
          "div",
          {},
          el("div", { class: "dmEntryTitle", text: s.name || s.id }),
          el("div", { text: s.charName || s.charId }),
          el("div", { class: "dmMuted", text: [s.series, s.drawers.length ? `Art: ${s.drawers.join(", ")}` : ""].filter(Boolean).join(" · ") }),
          s.content ? el("div", { class: "dmBlurb", text: s.content }) : "",
        ),
      );
    if (named.length) box.append(cardList(named, card));
    if (defaults.length) {
      box.append(el("h3", { class: "dmSubhead", text: "Default and promotion art for new operators" }));
      box.append(cardList(defaults, card));
    }
    return box;
  }

  function renderBanners(list) {
    return cardList(list, (b) => {
      const id = b.id.toLowerCase();
      const art = imagesInFolder(id).filter((i) => /\/char\d\.png$/i.test(i.path));
      return el(
        "div",
        { class: "dmEntry dmEntryWide" },
        el(
          "div",
          {},
          findImage(`pic${id}`, ["homebanners"]) ? thumb(findImage(`pic${id}`, ["homebanners"]), "dmBanner") : "",
          el("div", { class: "dmArtRow" }, ...art.map((a) => thumb(a, "dmIcon"))),
        ),
        el(
          "div",
          {},
          el("div", { class: "dmEntryTitle", text: b.name || b.id }),
          el("div", { class: "dmMuted", text: `${b.id} · ${b.ruleType || ""}` }),
          el("div", { text: `${fmtTime(b.openTime)} – ${fmtTime(b.endTime)}` }),
          el("a", { href: Datamine.href("/datamine/media/", { update: mediaIndex?.id, cat: "banners", q: id }), text: "All banner images" }),
        ),
      );
    });
  }

  function renderEvents(list) {
    return cardList(list, (e) => {
      const badge = e.status === "rescheduled" ? "Dates changed" : e.isRerun ? "Rerun" : "New";
      const dates =
        e.status === "rescheduled" && e.oldStartTime
          ? `${fmtTime(e.startTime)} – ${fmtTime(e.endTime)} (was ${fmtTime(e.oldStartTime)})`
          : `${fmtTime(e.startTime)} – ${fmtTime(e.endTime)}`;
      return el(
        "div",
        { class: "dmEntry dmEntryText" },
        el(
          "div",
          {},
          el("div", { class: "dmEntryTitle" }, e.name || e.id, el("span", { class: "dmBadge", text: badge })),
          el("div", { class: "dmMuted", text: [e.displayType, e.id, e.newStages ? `${e.newStages} new stages` : ""].filter(Boolean).join(" · ") }),
          el("div", { text: dates }),
        ),
      );
    });
  }

  function renderEnemies(list) {
    const visible = list.filter((e) => !e.hidden);
    const hidden = list.length - visible.length;
    const box = cardList(visible, (e) =>
      el(
        "div",
        { class: "dmEntry" },
        thumb(findImage(e.id, ["arts/enemies"]), "dmIcon"),
        el(
          "div",
          {},
          el("div", { class: "dmEntryTitle", text: e.name || e.id }),
          el("div", { class: "dmMuted", text: [e.index, e.level].filter(Boolean).join(" · ") }),
          e.description ? el("div", { class: "dmBlurb", text: e.description }) : "",
        ),
      ),
    );
    if (hidden) box.append(el("p", { class: "dmMuted", text: `Plus ${hidden} variant${hidden === 1 ? "" : "s"} hidden from the in-game handbook.` }));
    return box;
  }

  function renderItems(list) {
    return cardList(list, (i) =>
      el(
        "div",
        { class: "dmEntry dmEntrySmall" },
        thumb(findImage(i.iconId, ["items/icons"]), "dmIconSmall"),
        el(
          "div",
          {},
          el("div", { class: "dmEntryTitle", text: i.name || i.id }),
          el("div", { class: "dmMuted", text: [stars(i.rarity), i.classifyType !== "NONE" && i.classifyType].filter(Boolean).join(" · ") }),
        ),
      ),
    );
  }

  function renderBalance(list) {
    const box = el("div", {});
    for (const b of list) {
      const title = b.kind === "skill" ? `${b.charName || "?"}: ${b.name || b.id}` : b.name || b.id;
      const table = el("table", { class: "dmChanges" });
      for (const c of b.changes) {
        const diff = typeof c.old === "number" && typeof c.new === "number" ? c.new - c.old : null;
        table.append(
          el(
            "tr",
            {},
            el("td", {}, el("code", { text: c.label || c.path.join(".") })),
            el("td", { class: "dmRemoved", text: String(c.old) }),
            el("td", { class: "dmAdded", text: `${c.new}${diff ? ` (${diff > 0 ? "+" : ""}${+diff.toFixed(3)})` : ""}` }),
          ),
        );
      }
      if (b.more) table.append(el("tr", {}, el("td", { class: "dmMuted", text: `… and ${b.more} more` })));
      box.append(el("h3", { class: "dmSubhead", text: title }), table);
    }
    return box;
  }

  // --- hand-written notes (tiny Markdown subset, see datamine/notes/README.md) -

  function inline(text) {
    const frag = document.createDocumentFragment();
    const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/[^)\s]*)\))/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      frag.append(text.slice(last, m.index));
      if (m[2]) frag.append(el("strong", { text: m[2] }));
      else if (m[3]) frag.append(el("em", { text: m[3] }));
      else if (m[4]) frag.append(el("code", { text: m[4] }));
      else frag.append(el("a", { href: m[6], text: m[5] }));
      last = re.lastIndex;
    }
    frag.append(text.slice(last));
    return frag;
  }

  function renderMarkdown(md) {
    const box = el("div", { class: "dmHandNotes" });
    let list = null;
    let para = [];
    const flush = () => {
      if (para.length) box.append(el("p", {}, inline(para.join(" "))));
      para = [];
    };
    for (const raw of md.split(/\r?\n/)) {
      const line = raw.trim();
      const h = /^(#{1,3})\s+(.*)$/.exec(line);
      const li = /^[-*]\s+(.*)$/.exec(line);
      if (!line) {
        flush();
        list = null;
      } else if (h) {
        flush();
        list = null;
        box.append(el(`h${h[1].length + 1}`, {}, inline(h[2])));
      } else if (li) {
        flush();
        if (!list) box.append((list = el("ul", {})));
        list.append(el("li", {}, inline(li[1])));
      } else {
        list = null;
        para.push(line);
      }
    }
    flush();
    return box;
  }

  async function loadHandNotes(id) {
    const box = $("dmHandNotes");
    box.hidden = true;
    box.replaceChildren();
    try {
      const res = await fetch(Datamine.notesUrl(id));
      if (!res.ok) return;
      const text = await res.text();
      if (!text.trim() || params.get("id") !== id) return;
      box.append(renderMarkdown(text));
      box.hidden = false;
    } catch {
      // no notes for this update
    }
  }

  // --- media matching ------------------------------------------------------------

  async function loadMediaFor(update) {
    mediaIndex = null;
    const list = (await Datamine.mediaUpdates().catch(() => null)) || [];
    const t = new Date(update.committedAt).getTime();
    let best = null;
    for (const m of list) {
      const d = Math.abs(new Date(m.committedAt).getTime() - t);
      if (d <= MEDIA_MATCH_DAYS * 86400000 && (!best || d < best.d)) best = { m, d };
    }
    if (!best) return;
    const media = await Datamine.media(best.m.id).catch(() => null);
    if (!media) return;
    const byName = new Map();
    for (const f of media.files) {
      const base = f.path.slice(f.path.lastIndexOf("/") + 1).replace(/\.(png|jpg)$/i, "").toLowerCase();
      if (!byName.has(base)) byName.set(base, []);
      byName.get(base).push(f.path);
    }
    mediaIndex = { id: best.m.id, sha: media.upstreamSha, byName, all: media.files.map((f) => f.path) };
  }

  // --- page --------------------------------------------------------------------------

  async function show(id) {
    const update = updates.find((u) => u.id === id) || updates[0];
    params.set("id", update.id);
    history.replaceState(null, "", `?${params}`);
    $("dmTitle").textContent = `${Datamine.formatDate(update.committedAt)} · data version ${update.prevDataVersion || "?"} → ${update.dataVersion || "?"}`;
    $("dmSections").replaceChildren();
    $("dmStatus").hidden = false;
    $("dmStatus").textContent = "Loading…";
    loadHandNotes(update.id);

    let summary = null;
    try {
      [summary] = await Promise.all([
        update.hasSummary === false ? null : Datamine.summary(update.id),
        loadMediaFor(update),
      ]);
    } catch (err) {
      $("dmStatus").textContent = `Couldn't load this update: ${err.message}`;
      return;
    }
    if (params.get("id") !== update.id) return;
    const links = $("dmLinks");
    links.replaceChildren(el("a", { href: Datamine.href("/datamine/raw/", { update: update.id }), text: "Raw diffs" }));
    if (mediaIndex) links.append(" · ", el("a", { href: Datamine.href("/datamine/media/", { update: mediaIndex.id }), text: "All new images" }));

    if (!summary) {
      $("dmStatus").textContent = "There's no readable summary for this update yet; the raw diffs have everything.";
      return;
    }
    const sections = [
      ["New operators", summary.operators, renderOperators],
      ["New outfits", summary.skins, renderSkins],
      ["Banners", summary.banners, renderBanners],
      ["Events", summary.events, renderEvents],
      ["Balance changes", summary.balance, renderBalance],
      ["New enemies", summary.enemies, renderEnemies],
      ["New items", summary.items, renderItems],
    ];
    const box = $("dmSections");
    for (const [title, list, render] of sections) {
      if (list && list.length) box.append(section(title, list.length, render(list)));
    }
    const tables = Object.entries(update.tables || {});
    const other = el("ul", { class: "dmTableCounts" });
    for (const [table, c] of tables) {
      other.append(
        el(
          "li",
          {},
          el("a", { href: Datamine.href("/datamine/raw/", { update: update.id, table }), text: table }),
          ` +${c.added} −${c.removed} ~${c.changed}`,
        ),
      );
    }
    box.append(section("Every changed table", tables.length, other));
    $("dmStatus").hidden = true;
  }

  function openLightbox(url, path) {
    $("dmLightboxImg").src = url;
    $("dmLightboxPath").textContent = path;
    $("dmLightboxOpen").href = url;
    $("dmLightbox").hidden = false;
  }

  function closeLightbox() {
    $("dmLightbox").hidden = true;
    $("dmLightboxImg").removeAttribute("src");
  }

  async function init() {
    $("dmLightboxClose").addEventListener("click", closeLightbox);
    $("dmLightbox").addEventListener("click", (e) => {
      if (e.target === $("dmLightbox")) closeLightbox();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeLightbox();
    });
    $("dmUpdate").addEventListener("change", () => show($("dmUpdate").value));
    try {
      updates = (await Datamine.updates()) || [];
    } catch (err) {
      $("dmStatus").textContent = `Couldn't load the update list: ${err.message}`;
      return;
    }
    if (!updates.length) {
      $("dmStatus").textContent = "No updates recorded yet.";
      return;
    }
    for (const u of updates) {
      $("dmUpdate").append(el("option", { value: u.id, text: `${Datamine.formatDate(u.committedAt)} · ${u.dataVersion || "?"} (${u.id})` }));
    }
    const wanted = params.get("id");
    $("dmUpdate").value = updates.some((u) => u.id === wanted) ? wanted : updates[0].id;
    show($("dmUpdate").value);
  }

  init();
})();
