// /datamine/: the list of recorded EN game-data updates.
(async function () {
  const { el } = Datamine;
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
      ? `No updates recorded yet. Watching from data version ${state.dataVersion}; the first diff appears with the next EN game update.`
      : "No datamine data yet.";
    return;
  }
  status.hidden = true;
  const table = document.getElementById("dmUpdateList");
  const body = table.querySelector("tbody");
  for (const u of updates) {
    const tables = Object.keys(u.tables || {}).length;
    body.append(
      el(
        "tr",
        {},
        el("td", { text: Datamine.formatDate(u.committedAt) }),
        el("td", { text: `${u.prevDataVersion || "?"} → ${u.dataVersion || "?"}` }),
        el("td", { text: String(tables) }),
        el("td", {}, el("a", { href: `/datamine/raw/?update=${encodeURIComponent(u.id)}`, text: "Raw diffs" })),
      ),
    );
  }
  table.hidden = false;
})();
