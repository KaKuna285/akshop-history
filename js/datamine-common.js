// Shared by the /datamine/ pages: where the datamine results are served
// (worker/index.js's /datamine-data/* route, reading what
// akgcc-extra-data/datamine.py wrote to R2) and small helpers.
const Datamine = (function () {
  const SERVER = "en";
  const BASE = `/datamine-data/${SERVER}/`;

  async function getJson(path) {
    const res = await fetch(BASE + path);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }

  return {
    BASE,
    updates: () => getJson("updates.json"),
    state: () => getJson("state.json"),
    tableDiff: (updateId, table) => getJson(`updates/${encodeURIComponent(updateId)}/${encodeURIComponent(table)}.json`),
    summary: (updateId) => getJson(`updates/${encodeURIComponent(updateId)}/summary.json`),
    mediaUpdates: () => getJson("media/updates.json"),
    media: (updateId) => getJson(`media/${encodeURIComponent(updateId)}.json`),
    // The site Worker's commit-pinned copy of an EN client file (see
    // worker/index.js, source "aa2en").
    mediaUrl: (sha, path) => `/mirror/aa2en/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`,
    diffUrl: (updateId, table) => `${BASE}updates/${encodeURIComponent(updateId)}/${encodeURIComponent(table)}.json`,
    formatDate: (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : "?"),
    el(tag, attrs = {}, ...children) {
      const node = document.createElement(tag);
      for (const [k, v] of Object.entries(attrs)) {
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = v;
        else node.setAttribute(k, v);
      }
      for (const c of children) node.append(c);
      return node;
    },
  };
})();
