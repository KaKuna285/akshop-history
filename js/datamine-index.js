// /datamine/: the recorded updates for one server -- game-data diffs and new images.
(function () {
  const { el } = Datamine;

  async function dataUpdates() {
    const status = document.getElementById("dmStatus");
    let updates;
    try {
      updates = (await Datamine.updates()) || [];
    } catch (err) {
      status.textContent = `Couldn't load the update list: ${err.message}`;
      return;
    }
    if (!updates.length) {
      const state = await Datamine.state().catch(() => null);
      status.textContent = state
        ? `No updates recorded yet. Watching from data version ${state.dataVersion}; the first diff appears with the next ${Datamine.SERVER_NAME} game update.`
        : "No datamine data yet.";
      return;
    }
    status.hidden = true;
    const table = document.getElementById("dmUpdateList");
    const body = table.querySelector("tbody");
    for (const u of updates) {
      body.append(
        el(
          "tr",
          {},
          el("td", { text: Datamine.formatDate(u.committedAt) }),
          el("td", { text: `${u.prevDataVersion || "?"} → ${u.dataVersion || "?"}` }),
          el("td", { text: String(Object.keys(u.tables || {}).length) }),
          el(
            "td",
            {},
            el("a", { href: Datamine.href("/datamine/update/", { id: u.id }), text: "Notes" }),
            " \u00b7 ",
            el("a", { href: Datamine.href("/datamine/raw/", { update: u.id }), text: "Raw diffs" }),
          ),
        ),
      );
    }
    table.hidden = false;
  }

  async function mediaUpdates() {
    const status = document.getElementById("dmMediaStatus");
    let updates;
    try {
      updates = (await Datamine.mediaUpdates()) || [];
    } catch (err) {
      status.textContent = `Couldn't load the image updates: ${err.message}`;
      return;
    }
    if (!updates.length) {
      status.textContent = `No client updates recorded yet. New images show up with the next ${Datamine.SERVER_NAME} client update.`;
      return;
    }
    status.hidden = true;
    const table = document.getElementById("dmMediaList");
    const body = table.querySelector("tbody");
    for (const u of updates) {
      const counts = Object.entries(u.counts || {}).sort((a, b) => b[1] - a[1]);
      const total = counts.reduce((sum, [, n]) => sum + n, 0);
      body.append(
        el(
          "tr",
          {},
          el("td", { text: Datamine.formatDate(u.committedAt) }),
          el("td", { text: String(total) }),
          el("td", { text: counts.slice(0, 4).map(([c, n]) => `${c} ${n}`).join(", ") }),
          el("td", {}, el("a", { href: Datamine.href("/datamine/media/", { update: u.id }), text: "Gallery" })),
        ),
      );
    }
    table.hidden = false;
  }

  dataUpdates();
  mediaUpdates();
})();
