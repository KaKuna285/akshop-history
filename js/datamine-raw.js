// /datamine/raw/: browse the raw per-table diffs of one recorded game-data
// update. Data shapes: see akgcc-extra-data/datamine.py's docstring.
// State lives in the query string (?update=<id>&table=<name>&q=<filter>),
// so a view can be linked.
(function () {
  const { el } = Datamine;
  const PAGE_SIZE = 200; // rows rendered at a time; "Show more" adds more
  const KINDS = ["added", "removed", "changed"];

  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let updates = [];
  let current = null; // {update, table, diff, rows: [{key, kind, value}], shown}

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

  // ["phases", 0, "attributesKeyFrames", 1, "data", "atk"] -> phases[0].attributesKeyFrames[1].data.atk
  function formatPath(path) {
    let out = "";
    for (const part of path) {
      if (typeof part === "number") out += `[${part}]`;
      else out += out ? `.${part}` : part;
    }
    return out || "(whole value)";
  }

  function pretty(value) {
    return el("pre", { class: "dmJson", text: JSON.stringify(value, null, 2) });
  }

  function countsBadge(counts) {
    const span = el("span", { class: "dmCounts" });
    if (counts.added) span.append(el("span", { class: "dmAdded", text: `+${counts.added}` }));
    if (counts.removed) span.append(el("span", { class: "dmRemoved", text: `−${counts.removed}` }));
    if (counts.changed) span.append(el("span", { class: "dmChanged", text: `~${counts.changed}` }));
    return span;
  }

  // --- update + table list -----------------------------------------------

  function showUpdate(id) {
    const update = updates.find((u) => u.id === id) || updates[0];
    setParam("update", update.id);
    $("dmUpdateInfo").textContent =
      `Data version ${update.prevDataVersion || "?"} → ${update.dataVersion || "?"}, ` +
      `released ${Datamine.formatDate(update.committedAt)}`;
    const nav = $("dmTables");
    nav.replaceChildren();
    const tables = Object.keys(update.tables).sort();
    for (const table of tables) {
      const link = el("a", { href: "#", "data-table": table }, el("span", { text: table }), countsBadge(update.tables[table]));
      link.addEventListener("click", (e) => {
        e.preventDefault();
        setParam("q", "");
        $("dmFilter").value = "";
        showTable(update, table);
      });
      nav.append(link);
    }
    if (!tables.length) nav.append(el("p", { class: "dmMuted", text: "No table changes in this update." }));
    const wanted = params.get("table");
    if (wanted && update.tables[wanted]) showTable(update, wanted);
    else $("dmTable").hidden = true;
  }

  // --- one table -----------------------------------------------------------

  async function showTable(update, table) {
    setParam("table", table);
    for (const a of $("dmTables").querySelectorAll("a")) a.classList.toggle("active", a.dataset.table === table);
    $("dmTable").hidden = false;
    $("dmTableName").textContent = table;
    $("dmRows").replaceChildren(el("p", { class: "dmMuted", text: "Loading…" }));
    $("dmDownload").href = Datamine.diffUrl(update.id, table);
    $("dmDownload").setAttribute("download", `${update.id}-${table}.json`);
    let diff;
    try {
      diff = await Datamine.tableDiff(update.id, table);
    } catch (err) {
      $("dmRows").replaceChildren(el("p", { class: "dmError", text: `Couldn't load this diff: ${err.message}` }));
      return;
    }
    if (params.get("table") !== table) return; // another table was picked meanwhile
    if (!diff) {
      $("dmRows").replaceChildren(el("p", { class: "dmError", text: "This diff file is missing." }));
      return;
    }
    const rows = [];
    for (const kind of KINDS) {
      $(`dmCount-${kind}`).textContent = `(${Object.keys(diff[kind] || {}).length})`;
      for (const [key, value] of Object.entries(diff[kind] || {})) {
        // Lower-cased text to filter on, built once per row.
        rows.push({ key, kind, value, search: (key + " " + JSON.stringify(value)).toLowerCase() });
      }
    }
    rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    current = { update, table, rows, shown: 0 };
    renderRows();
  }

  function visibleRows() {
    const kinds = new Set([...document.querySelectorAll(".dmKind:checked")].map((c) => c.value));
    const q = $("dmFilter").value.trim().toLowerCase();
    return current.rows.filter((r) => kinds.has(r.kind) && (!q || r.search.includes(q)));
  }

  function renderRows(append = false) {
    if (!current) return;
    const list = visibleRows();
    const box = $("dmRows");
    if (!append) {
      box.replaceChildren();
      current.shown = 0;
    }
    const next = list.slice(current.shown, current.shown + PAGE_SIZE);
    for (const row of next) box.append(renderRow(row));
    current.shown += next.length;
    if (!list.length) box.append(el("p", { class: "dmMuted", text: "No rows match." }));
    $("dmMore").hidden = current.shown >= list.length;
    $("dmMore").textContent = `Show more (${list.length - current.shown} left)`;
  }

  function renderRow(row) {
    const label =
      row.kind === "changed" ? `${row.value.length} field${row.value.length === 1 ? "" : "s"} changed` : row.kind;
    const details = el(
      "details",
      { class: `dmRow dmRow-${row.kind}` },
      el("summary", {}, el("code", { text: row.key }), el("span", { class: "dmKindLabel", text: label })),
    );
    // Bodies are built on first open: big tables have thousands of rows.
    details.addEventListener(
      "toggle",
      () => {
        if (!details.open || details.dataset.built) return;
        details.dataset.built = "1";
        details.append(row.kind === "changed" ? renderChanges(row.value) : pretty(row.value));
      },
      { once: false },
    );
    return details;
  }

  function renderChanges(changes) {
    const table = el("table", { class: "dmChanges" });
    table.append(el("tr", {}, el("th", { text: "Field" }), el("th", { text: "Old" }), el("th", { text: "New" })));
    for (const c of changes) {
      const cell = (has, value, cls) =>
        has ? el("td", { class: cls }, pretty(value)) : el("td", { class: "dmMuted", text: "(none)" });
      table.append(
        el(
          "tr",
          {},
          el("td", {}, el("code", { text: formatPath(c.path) })),
          cell("old" in c, c.old, "dmRemoved"),
          cell("new" in c, c.new, "dmAdded"),
        ),
      );
    }
    return table;
  }

  // --- start ---------------------------------------------------------------

  async function init() {
    let filterTimer = null;
    $("dmFilter").value = params.get("q") || "";
    $("dmFilter").addEventListener("input", () => {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(() => {
        setParam("q", $("dmFilter").value.trim());
        renderRows();
      }, 200);
    });
    for (const box of document.querySelectorAll(".dmKind")) box.addEventListener("change", () => renderRows());
    $("dmMore").addEventListener("click", () => renderRows(true));
    $("dmUpdate").addEventListener("change", () => {
      setParam("table", "");
      showUpdate($("dmUpdate").value);
    });

    try {
      updates = (await Datamine.updates()) || [];
    } catch (err) {
      status(`Couldn't load the update list: ${err.message}`);
      return;
    }
    if (!updates.length) {
      const state = await Datamine.state().catch(() => null);
      status(
        state
          ? `No updates recorded yet. Watching from data version ${state.dataVersion}; the first diff appears with the next ${Datamine.SERVER_NAME} game update.`
          : "No datamine data yet.",
      );
      return;
    }
    status("");
    for (const u of updates) {
      $("dmUpdate").append(
        el("option", { value: u.id, text: `${Datamine.formatDate(u.committedAt)} · ${u.dataVersion || "?"} (${u.id})` }),
      );
    }
    const wanted = params.get("update");
    $("dmUpdate").value = updates.some((u) => u.id === wanted) ? wanted : updates[0].id;
    showUpdate($("dmUpdate").value);
  }

  init();
})();
