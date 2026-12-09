// Shared by the /datamine/ pages: where the datamine results are served
// (worker/index.js's /datamine-data/* route, reading what
// akgcc-extra-data/datamine.py wrote to R2) and small helpers.
const Datamine = (function () {
  // Which game server's updates to show: ?server=cn, otherwise EN. Every
  // datamine link carries it (see href()), so it sticks while browsing.
  const SERVERS = { en: "EN", cn: "CN" };
  const asked = new URLSearchParams(location.search).get("server");
  const SERVER = Object.hasOwn(SERVERS, asked) ? asked : "en";
  const BASE = `/datamine-data/${SERVER}/`;

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) node.append(c);
    return node;
  }

  // A datamine page URL with the current server added (EN is the default,
  // so it's left out).
  function href(path, params = {}) {
    const qs = new URLSearchParams();
    if (SERVER !== "en") qs.set("server", SERVER);
    for (const [k, v] of Object.entries(params)) if (v != null && v !== "") qs.set(k, v);
    const s = qs.toString();
    return s ? `${path}?${s}` : path;
  }

  // Header: the server name in the title and an EN/CN switch next to it.
  // The switch goes to the overview, since update ids differ per server.
  function setUpHeader() {
    const title = document.getElementById("pageTitle");
    if (title) {
      title.textContent = title.textContent.replace("(EN)", `(${SERVERS[SERVER]})`);
      title.href = href(new URL(title.href, location.href).pathname);
      const sw = el("span", { class: "dmServerSwitch" });
      for (const [id, label] of Object.entries(SERVERS)) {
        const link = el("a", { href: id === "en" ? "/datamine/" : `/datamine/?server=${id}`, text: label });
        if (id === SERVER) link.setAttribute("aria-current", "true");
        sw.append(link);
      }
      title.after(sw);
    }
    if (document.title.includes("(EN)")) document.title = document.title.replace("(EN)", `(${SERVERS[SERVER]})`);
    else if (SERVER !== "en") document.title += ` (${SERVERS[SERVER]})`;
    const back = document.getElementById("backButton");
    if (back) back.href = href("/datamine/");
    for (const node of document.querySelectorAll(".dmServerName")) node.textContent = SERVERS[SERVER];
  }

  async function getJson(path) {
    const res = await fetch(BASE + path);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", setUpHeader);
  else setUpHeader();

  return {
    SERVER,
    SERVER_NAME: SERVERS[SERVER],
    BASE,
    href,
    updates: () => getJson("updates.json"),
    state: () => getJson("state.json"),
    tableDiff: (updateId, table) => getJson(`updates/${encodeURIComponent(updateId)}/${encodeURIComponent(table)}.json`),
    summary: (updateId) => getJson(`updates/${encodeURIComponent(updateId)}/summary.json`),
    mediaUpdates: () => getJson("media/updates.json"),
    media: (updateId) => getJson(`media/${encodeURIComponent(updateId)}.json`),
    // The site Worker's commit-pinned copy of a client file (see
    // worker/index.js, sources "aa2en" and "aa2cn").
    mediaUrl: (sha, path) => `/mirror/aa2${SERVER}/${sha}/${path.split("/").map(encodeURIComponent).join("/")}`,
    // Hand-written notes: datamine/notes/<id>.md for EN, notes/<server>/<id>.md otherwise.
    notesUrl: (updateId) => `/datamine/notes/${SERVER === "en" ? "" : `${SERVER}/`}${encodeURIComponent(updateId)}.md`,
    diffUrl: (updateId, table) => `${BASE}updates/${encodeURIComponent(updateId)}/${encodeURIComponent(table)}.json`,
    formatDate: (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : "?"),
    el,
  };
})();
