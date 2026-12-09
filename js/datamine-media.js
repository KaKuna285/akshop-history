// /datamine/media/: the images a client update added (or replaced),
// as a gallery grouped by category and folder. Lists come from
// akgcc-extra-data/datamine.py's media part; the images themselves load
// through the site Worker's /mirror/aa2<server>/ route.
// State in the query string: ?update=<id>&cat=<category>&q=<filter>&changed=1
(function () {
  const { el } = Datamine;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const PAGE_SIZE = 120; // images per "Show more"
  // Display order and names; anything else goes under its own name.
  const CATEGORIES = {
    skins: "Skins & operator art",
    banners: "Banners",
    events: "Events",
    enemies: "Enemies",
    story: "Story",
    shop: "Shop",
    items: "Items & skills",
    ui: "UI",
    other: "Other",
  };

  let updates = [];
  let media = null; // {upstreamSha, files}
  let shown = 0;

  function setParam(name, value) {
    if (value) params.set(name, value);
    else params.delete(name);
    const qs = params.toString();
    history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
  }

  function status(text) {
    $("dmStatus").textContent = text;
    $("dmStatus").hidden = !text;
  }

  // "assets/dyn/[[en]]/ui/gacha/double_en_42_0_9/bk.png" -> folder
  // "ui/gacha/double_en_42_0_9", name "bk.png"
  function split(path) {
    const rel = path.replace(/^assets\/dyn\//, "").replace(/^\[\[\w+\]\]\//, "");
    const i = rel.lastIndexOf("/");
    return { folder: i < 0 ? "" : rel.slice(0, i), name: rel.slice(i + 1) };
  }

  function currentFiles() {
    const changedToo = $("dmChangedToo").checked;
    const q = $("dmFilter").value.trim().toLowerCase();
    return media.files.filter((f) => (changedToo || f.status === "A") && (!q || f.path.toLowerCase().includes(q)));
  }

  function renderChips(files) {
    const counts = {};
    for (const f of files) counts[f.category] = (counts[f.category] || 0) + 1;
    const cats = Object.keys(CATEGORIES).filter((c) => counts[c]);
    for (const c of Object.keys(counts)) if (!cats.includes(c)) cats.push(c);
    let cat = params.get("cat");
    if (!cats.includes(cat)) cat = cats[0] || null;
    const box = $("dmCategories");
    box.replaceChildren();
    for (const c of cats) {
      const chip = el("button", { class: `dmChip${c === cat ? " active" : ""}`, type: "button" });
      chip.append(`${CATEGORIES[c] || c} `, el("span", { class: "dmMuted", text: String(counts[c]) }));
      chip.addEventListener("click", () => {
        setParam("cat", c);
        render();
      });
      box.append(chip);
    }
    return cat;
  }

  function render(append = false) {
    if (!media) return;
    const files = currentFiles();
    const cat = renderChips(files);
    const list = files.filter((f) => f.category === cat);
    const gallery = $("dmGallery");
    if (!append) {
      gallery.replaceChildren();
      shown = 0;
    }
    if (!list.length) {
      status(media.files.length ? "No images match." : "This update added no images.");
      return;
    }
    status("");
    // Grouped by folder: a banner's pieces, an event's art, one operator's skins.
    const next = list.slice(shown, shown + PAGE_SIZE);
    let lastFolder = append && shown ? split(list[shown - 1].path).folder : null;
    let grid = append ? gallery.querySelector(".dmGrid:last-of-type") : null;
    for (const f of next) {
      const { folder, name } = split(f.path);
      if (folder !== lastFolder || !grid) {
        gallery.append(el("h3", { class: "dmFolder", text: folder || "(top level)" }));
        grid = el("div", { class: "dmGrid" });
        gallery.append(grid);
        lastFolder = folder;
      }
      grid.append(card(f, name));
    }
    shown += next.length;
    gallery.querySelector("#dmMoreMedia")?.remove();
    if (shown < list.length) {
      const more = el("button", { id: "dmMoreMedia", class: "button", type: "button", text: `Show more (${list.length - shown} left)` });
      more.addEventListener("click", () => render(true));
      gallery.append(more);
    }
  }

  function card(f, name) {
    const url = Datamine.mediaUrl(media.upstreamSha, f.path);
    const img = el("img", { src: url, alt: name, loading: "lazy", decoding: "async" });
    img.addEventListener("error", () => img.replaceWith(el("div", { class: "dmImgError", text: "Couldn't load" })), {
      once: true,
    });
    const fig = el(
      "figure",
      { class: "dmCard", tabindex: "0", title: f.path },
      el("div", { class: "dmThumb" }, img),
      el("figcaption", {}, el("span", { text: name }), f.status === "M" ? el("span", { class: "dmChanged", text: " replaced" }) : ""),
    );
    const open = () => openLightbox(url, f.path);
    fig.addEventListener("click", open);
    fig.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
    });
    return fig;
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

  async function showUpdate(id) {
    const update = updates.find((u) => u.id === id) || updates[0];
    setParam("update", update.id);
    $("dmGallery").replaceChildren();
    status("Loading…");
    try {
      media = await Datamine.media(update.id);
    } catch (err) {
      status(`Couldn't load this update: ${err.message}`);
      return;
    }
    if (params.get("update") !== update.id) return;
    if (!media) {
      status("This update's file list is missing.");
      return;
    }
    render();
  }

  async function init() {
    $("dmFilter").value = params.get("q") || "";
    $("dmChangedToo").checked = params.get("changed") === "1";
    let timer = null;
    $("dmFilter").addEventListener("input", () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        setParam("q", $("dmFilter").value.trim());
        render();
      }, 200);
    });
    $("dmChangedToo").addEventListener("change", () => {
      setParam("changed", $("dmChangedToo").checked ? "1" : "");
      render();
    });
    $("dmUpdate").addEventListener("change", () => {
      setParam("cat", "");
      showUpdate($("dmUpdate").value);
    });
    $("dmLightboxClose").addEventListener("click", closeLightbox);
    $("dmLightbox").addEventListener("click", (e) => {
      if (e.target === $("dmLightbox")) closeLightbox();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeLightbox();
    });

    try {
      updates = (await Datamine.mediaUpdates()) || [];
    } catch (err) {
      status(`Couldn't load the update list: ${err.message}`);
      return;
    }
    if (!updates.length) {
      status(`No client updates recorded yet. New images show up here with the next ${Datamine.SERVER_NAME} client update.`);
      return;
    }
    for (const u of updates) {
      const total = Object.values(u.counts || {}).reduce((a, b) => a + b, 0);
      $("dmUpdate").append(el("option", { value: u.id, text: `${Datamine.formatDate(u.committedAt)} · ${total} images (${u.id})` }));
    }
    const wanted = params.get("update");
    $("dmUpdate").value = updates.some((u) => u.id === wanted) ? wanted : updates[0].id;
    showUpdate($("dmUpdate").value);
  }

  init();
})();
