"""Datamine: record what changed in each new game-data update (EN or CN).

Compares one server's game-data tables (<server>/gamedata/excel/*.json) on the
ArknightsAssets/ArknightsGamedata mirror between the last update this
script saw and the mirror's current one, and writes a structured diff per
table. The site's /datamine/ pages read the results.

Nothing is committed to this repo: the results go to the R2 bucket (see
R2Store below), under

    datamine/<server>/state.json            last mirror commit processed
    datamine/<server>/updates.json          every update seen, newest first,
                                            with per-table change counts
    datamine/<server>/updates/<id>/<table>.json   one table's diff

The previous version's tables are not stored anywhere: the mirror is a git
repo, so the old tables are read straight from the commit recorded in
state.json. The first run (no state.json yet) only records the current
commit as a baseline; the first diff appears with the next update.

Diff format (one table): the table is split into "rows" -- the records
inside it, e.g. one operator in character_table, one skin in
skin_table/charSkins, one stage in stage_table/stages (see split_rows()) --
and each row is reported as added, removed or changed:

    {"table": "...", "added": {rowKey: row}, "removed": {rowKey: row},
     "changed": {rowKey: [{"path": [...], "old": ..., "new": ...}, ...]}}

A changed row lists only the fields that differ ("old" missing = added
field, "new" missing = removed field).

Usage:
    python datamine.py                  # workflow: uses R2 (env vars below)
    python datamine.py --local <dir>    # writes to <dir> instead of R2
    --server en|cn                      which server (default en)
    python datamine.py --local <dir> --from <sha> --to <sha>
                                        # diff two mirror commits (testing)
    --media-from/--media-to <sha>       the same for the media part (below)
    --only data|media                   run just one part
    --rebuild-summaries                 (re)build every update's summary.json

R2 credentials (repo secrets in the workflow): R2_ACCOUNT_ID,
R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, and optionally R2_BUCKET
(default "akshop-mirror", the bucket the site Worker already serves from).
"""

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone

from datamine_summary import build_summary

MIRROR_REPO = "https://github.com/ArknightsAssets/ArknightsGamedata"
SERVERS = ("en", "cn")
SERVER = "en"
PREFIX = f"datamine/{SERVER}"
EXCEL_DIR = f"{SERVER}/gamedata/excel"


def set_server(server):
    """Point every path below at one server (see SERVERS)."""
    global SERVER, PREFIX, EXCEL_DIR, ASSETS_BRANCH, MEDIA_PREFIX
    SERVER = server
    PREFIX = f"datamine/{server}"
    EXCEL_DIR = f"{server}/gamedata/excel"
    ASSETS_BRANCH = server
    MEDIA_PREFIX = f"{PREFIX}/media"

# How deep split_rows() may go looking for records (root = 0).
MAX_SPLIT_DEPTH = 3


# --- storage -----------------------------------------------------------------


class LocalStore:
    """Files under a local directory (for testing)."""

    def __init__(self, root):
        self.root = root

    def get_json(self, key):
        path = os.path.join(self.root, key)
        if not os.path.exists(path):
            return None
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def put_json(self, key, value):
        path = os.path.join(self.root, key)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(value, f, ensure_ascii=False, separators=(",", ":"))


class R2Store:
    """Objects in the R2 bucket, through its S3-compatible API."""

    def __init__(self):
        import boto3  # only needed in the workflow

        account = os.environ["R2_ACCOUNT_ID"]
        self.bucket = os.environ.get("R2_BUCKET") or "akshop-mirror"
        self.s3 = boto3.client(
            "s3",
            endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
            aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
            aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
            region_name="auto",
        )

    def get_json(self, key):
        try:
            obj = self.s3.get_object(Bucket=self.bucket, Key=key)
        except self.s3.exceptions.NoSuchKey:
            return None
        return json.loads(obj["Body"].read())

    def put_json(self, key, value):
        body = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.s3.put_object(
            Bucket=self.bucket,
            Key=key,
            Body=body,
            ContentType="application/json; charset=utf-8",
        )


# --- mirror (git) --------------------------------------------------------------


class Mirror:
    """A blobless, sparse clone of the mirror: commits and trees only, file
    contents fetched on demand, so reading a few tables at two commits
    costs a few tens of MB rather than the whole repo."""

    def __init__(self, workdir, repo=MIRROR_REPO, branch=None, name="mirror"):
        self.dir = os.path.join(workdir, name)
        branch_args = ["--branch", branch] if branch else []
        self._git(
            "clone", "--quiet", "--depth", "1", "--filter=blob:none",
            "--no-checkout", *branch_args, repo, self.dir, cwd=workdir,
        )

    def _git(self, *args, cwd=None):
        return subprocess.run(
            ["git", *args],
            cwd=cwd or self.dir,
            check=True,
            capture_output=True,
        ).stdout

    def head(self):
        return self._git("rev-parse", "HEAD").decode().strip()

    def fetch(self, sha):
        """Make an older commit available. False if the mirror no longer has
        it (e.g. its history was rewritten)."""
        try:
            self._git("fetch", "--quiet", "--depth", "1", "--filter=blob:none", "origin", sha)
            return True
        except subprocess.CalledProcessError as exc:
            print(f"Can't fetch mirror commit {sha}: {exc.stderr.decode().strip()}")
            return False

    def commit_date(self, sha):
        return self._git("show", "-s", "--format=%cI", sha).decode().strip()

    def last_change(self, old, new):
        """The newest commit up to `new` that touched this server's tables (the
        mirror also gets commits for the other servers after it), for the update's id and
        date. Needs the history between the two commits, so this deepens the
        clone back to `old` first -- commits and trees only, which is cheap."""
        try:
            since = self._git("show", "-s", "--format=%ct", old).decode().strip()
            self._git("fetch", "--quiet", "--filter=blob:none", f"--shallow-since={int(since) - 86400}", "origin", new)
            sha = self._git("log", "-1", "--format=%H", new, "--", EXCEL_DIR).decode().strip()
            return sha or new
        except subprocess.CalledProcessError as exc:
            print(f"Can't find the last {SERVER} commit: {exc.stderr.decode().strip()}")
            return new

    def last_complete(self, marker="segment hot_update_list", depth=300):
        """The newest commit whose message ends with `marker`. The asset dump
        pushes one client update as several commits ("segment 1931/7680",
        ..., "segment hot_update_list"); the marker one is the last, so a
        run that lands while a big update is still being pushed waits for
        it instead of recording half of it. None if there's none nearby."""
        self._git("fetch", "--quiet", "--depth", str(depth), "--filter=blob:none", "origin")
        out = self._git("log", "--format=%H %s", "FETCH_HEAD").decode()
        for line in out.splitlines():
            sha, _, subject = line.partition(" ")
            if subject.strip().endswith(marker):
                return sha
        return None

    def changed_tables(self, old, new):
        out = self._git("diff", "--name-only", old, new, "--", EXCEL_DIR).decode()
        names = []
        for path in out.splitlines():
            if path.endswith(".json"):
                names.append(os.path.basename(path)[: -len(".json")])
        return sorted(names)

    def read_text(self, sha, path):
        try:
            return self._git("show", f"{sha}:{path}").decode("utf-8")
        except subprocess.CalledProcessError:
            return None

    def read_table(self, sha, table):
        text = self.read_text(sha, f"{EXCEL_DIR}/{table}.json")
        return None if text is None else json.loads(text)

    def data_version(self, sha):
        text = self.read_text(sha, f"{EXCEL_DIR}/data_version.txt") or ""
        for line in text.splitlines():
            if line.startswith("VersionControl:"):
                return line.split(":", 1)[1].strip()
        return None


# --- diffing ---------------------------------------------------------------------


def list_key(items):
    """The field that identifies each entry of a list of records, if there
    is one: an "id"/"...Id" field (or failing that "name"/"key") that every
    entry has, with unique values."""
    if not items or not all(isinstance(x, dict) for x in items):
        return None
    fields = [f for f in items[0] if f == "id" or f.endswith("Id")]
    fields += [f for f in ("name", "key") if f in items[0]]
    for field in fields:
        values = [x.get(field) for x in items]
        if all(isinstance(v, (str, int)) for v in values) and len(set(values)) == len(values):
            return field
    return None


def is_record_container(node):
    """Whether a node is a collection of records (to be split into rows)
    rather than a record itself: a non-empty dict whose values are all
    dicts, or a list of dicts with an id field."""
    if isinstance(node, dict):
        return bool(node) and all(isinstance(v, dict) for v in node.values())
    if isinstance(node, list):
        return list_key(node) is not None
    return False


def children(node):
    if isinstance(node, dict):
        return list(node.items())
    field = list_key(node)
    return [(str(x[field]), x) for x in node]


def split_rows(table):
    """Flatten a table into {rowKey: row}. The root is always split;
    deeper nodes are split while they look like collections of records,
    so e.g. skin_table's rows are "charSkins/<skinId>" and activity_table's
    are "basicInfo/<actId>", "activity/<TYPE>/<actId>", ...
    Keys are joined with "/" (ids never contain one)."""
    rows = {}

    def walk(node, prefix, depth):
        if depth == 0 and isinstance(node, list) and list_key(node) is None:
            # A root list without ids: rows by position.
            for i, item in enumerate(node):
                rows[f"[{i}]"] = item
            return
        split = depth == 0 and isinstance(node, (dict, list))
        split = split or (depth < MAX_SPLIT_DEPTH and is_record_container(node))
        if not split:
            rows[prefix] = node
            return
        if not node:
            # Keep empty containers as rows, so one filling up shows as a change.
            rows[prefix] = node
            return
        for key, child in children(node):
            walk(child, f"{prefix}/{key}" if prefix else str(key), depth + 1)

    walk(table, "", 0)
    return rows


MISSING = object()


def field_changes(old, new, path=()):
    """Field-level differences between two values, as path/old/new entries."""
    if type(old) is type(new) and isinstance(old, dict):
        changes = []
        for key in list(old) + [k for k in new if k not in old]:
            changes += field_changes(old.get(key, MISSING), new.get(key, MISSING), path + (key,))
        return changes
    if type(old) is type(new) and isinstance(old, list):
        field = list_key(old) if old and len(old) != len(new) else None
        if field and list_key(new) == field:
            # Entries were added or removed in a list of records with ids:
            # match entries by id, not position, so an inserted entry doesn't
            # make every later one "changed". (Same length: by position, so
            # e.g. an operator's phases stay phase 0, 1, 2.)
            o = {str(x[field]): x for x in old}
            n = {str(x[field]): x for x in new}
            changes = []
            for key in list(o) + [k for k in n if k not in o]:
                changes += field_changes(o.get(key, MISSING), n.get(key, MISSING), path + (f"{field}={key}",))
            return changes
        changes = []
        for i in range(max(len(old), len(new))):
            a = old[i] if i < len(old) else MISSING
            b = new[i] if i < len(new) else MISSING
            changes += field_changes(a, b, path + (i,))
        return changes
    if old == new and type(old) is type(new):
        return []
    entry = {"path": list(path)}
    if old is not MISSING:
        entry["old"] = old
    if new is not MISSING:
        entry["new"] = new
    return [entry]


def diff_table(name, old, new):
    old_rows = split_rows(old) if old is not None else {}
    new_rows = split_rows(new) if new is not None else {}
    added = {k: v for k, v in new_rows.items() if k not in old_rows}
    removed = {k: v for k, v in old_rows.items() if k not in new_rows}
    changed = {}
    for key in old_rows.keys() & new_rows.keys():
        changes = field_changes(old_rows[key], new_rows[key])
        if changes:
            changed[key] = changes
    return {
        "table": name,
        "added": dict(sorted(added.items())),
        "removed": dict(sorted(removed.items())),
        "changed": dict(sorted(changed.items())),
    }


# --- main --------------------------------------------------------------------


def write_summary(store, mirror, uid, new_sha, diffs):
    """The readable summary (datamine_summary.py) next to the diffs. A
    failure here is reported but doesn't lose the diffs: the update is
    recorded without a summary, and --rebuild-summaries can add it later."""
    cache = {}

    def table(name):
        if name not in cache:
            cache[name] = mirror.read_table(new_sha, name)
        return cache[name]

    try:
        summary = build_summary(diffs, table)
    except Exception as exc:  # noqa: BLE001
        import traceback

        traceback.print_exc()
        print(f"::warning::Couldn't build the summary for {uid}: {exc}")
        return False
    store.put_json(f"{PREFIX}/updates/{uid}/summary.json", summary)
    print(f"Summary for {uid}: " + ", ".join(f"{k} {len(v)}" for k, v in summary.items() if v))
    return True


def rebuild_summaries(store):
    """(Re)build summary.json for every recorded update, from the two mirror
    commits each one recorded -- for updates recorded before summaries
    existed, or after the summary rules change."""
    updates = store.get_json(f"{PREFIX}/updates.json") or []
    with tempfile.TemporaryDirectory() as workdir:
        mirror = Mirror(workdir)
        for u in updates:
            old, new = u.get("prevUpstreamSha"), u.get("upstreamSha")
            if not (old and new and mirror.fetch(old) and mirror.fetch(new)):
                print(f"{u.get('id')}: commits not available, skipped.")
                continue
            diffs = {}
            for table in u.get("tables", {}):
                diffs[table] = diff_table(table, mirror.read_table(old, table), mirror.read_table(new, table))
            u["hasSummary"] = write_summary(store, mirror, u["id"], new, diffs)
    store.put_json(f"{PREFIX}/updates.json", updates)


def update_id(committed_at, sha):
    """"2026-11-30-50489b2": sortable, readable, and unique even when two
    updates share a data version (hotfixes)."""
    return f"{committed_at[:10]}-{sha[:7]}"


def run(store, old_sha=None, new_sha=None):
    with tempfile.TemporaryDirectory() as workdir:
        mirror = Mirror(workdir)
        if new_sha:
            if not mirror.fetch(new_sha):
                sys.exit(f"Mirror commit {new_sha} not found.")
        else:
            new_sha = mirror.head()

        state = store.get_json(f"{PREFIX}/state.json")
        if old_sha is None and state:
            old_sha = state.get("upstreamSha")
        new_version = mirror.data_version(new_sha)
        new_state = {
            "upstreamSha": new_sha,
            "dataVersion": new_version,
            "checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }

        if old_sha is None:
            print(f"No previous state: recording {new_sha[:7]} (data version {new_version}) as the baseline.")
            store.put_json(f"{PREFIX}/state.json", new_state)
            if store.get_json(f"{PREFIX}/updates.json") is None:
                store.put_json(f"{PREFIX}/updates.json", [])
            return
        if old_sha == new_sha:
            print(f"Mirror still at {new_sha[:7]}: nothing new.")
            return
        if not mirror.fetch(old_sha):
            print("Previous commit is gone from the mirror: starting a new baseline.")
            store.put_json(f"{PREFIX}/state.json", new_state)
            return

        tables = mirror.changed_tables(old_sha, new_sha)
        if not tables:
            print(f"Mirror moved to {new_sha[:7]} but no {SERVER} tables changed.")
            store.put_json(f"{PREFIX}/state.json", new_state)
            return

        en_sha = mirror.last_change(old_sha, new_sha)
        committed_at = mirror.commit_date(en_sha)
        uid = update_id(committed_at, en_sha)
        summary = {}
        diffs = {}
        for table in tables:
            diff = diff_table(
                table,
                mirror.read_table(old_sha, table),
                mirror.read_table(new_sha, table),
            )
            counts = {k: len(diff[k]) for k in ("added", "removed", "changed")}
            print(f"{table}: {counts}")
            if not any(counts.values()):
                continue  # only formatting/key order changed
            store.put_json(f"{PREFIX}/updates/{uid}/{table}.json", diff)
            summary[table] = counts
            diffs[table] = diff
        has_summary = write_summary(store, mirror, uid, new_sha, diffs)

        updates = store.get_json(f"{PREFIX}/updates.json") or []
        updates = [u for u in updates if u.get("id") != uid]
        updates.insert(
            0,
            {
                "id": uid,
                "dataVersion": new_version,
                "prevDataVersion": mirror.data_version(old_sha),
                "upstreamSha": en_sha,
                "prevUpstreamSha": old_sha,
                "committedAt": committed_at,
                "detectedAt": new_state["checkedAt"],
                "tables": summary,
                "hasSummary": has_summary,
            },
        )
        updates.sort(key=lambda u: u["committedAt"], reverse=True)
        store.put_json(f"{PREFIX}/updates.json", updates)
        # Written last: if anything above failed, the next run retries this update.
        store.put_json(f"{PREFIX}/state.json", new_state)
        print(f"Recorded update {uid}: {len(summary)} tables changed.")


# --- media (new client files) -------------------------------------------------
#
# Each game client's own files are dumped to a branch (`en`, `cn`) of
# ArknightsAssets/ArknightsAssets2, one update ending in a
# "segment hot_update_list" commit (see Mirror.last_complete). Comparing
# two commits' trees (no file contents needed) lists every image the update
# added or replaced. Only that list is stored, under
#
#     datamine/<server>/media-state.json          last asset commit processed
#     datamine/<server>/media/updates.json        every asset update seen, newest
#                                                 first, with per-category counts
#     datamine/<server>/media/<id>.json           {"upstreamSha", "files": [
#                                                   {"path", "status", "category"}]}
#
# The /datamine/media/ page shows the images through the site Worker's
# /mirror/aa2<server>/<sha>/<path> route, which copies each one into R2 the
# first time it's viewed (pinned to the commit, so it stays viewable even
# if the dump later changes or drops it).

ASSETS_REPO = "https://github.com/ArknightsAssets/ArknightsAssets2"
ASSETS_BRANCH = SERVER
MEDIA_PREFIX = f"{PREFIX}/media"
MEDIA_EXTS = (".png", ".jpg")

# (category, path prefixes) -- first match wins, checked against the path
# with "assets/dyn/" and any "[[en]]/"-style localisation folder removed.
MEDIA_CATEGORIES = [
    ("banners", ("arts/ui/homebanners/", "ui/gacha/")),
    ("skins", ("arts/characters/", "arts/charportraits/", "arts/charavatars/",
               "arts/shopskinportraits/", "ui/skin/")),
    ("enemies", ("arts/enemies/",)),
    ("events", ("activity/", "retro/", "crisisv2seasons/", "ui/activity/")),
    ("story", ("avg/",)),
    ("shop", ("arts/shop/",)),
    ("items", ("arts/items/", "arts/skills/", "arts/building/")),
    ("ui", ("ui/", "arts/ui/")),
]


def media_category(path):
    rel = re.sub(r"^\[\[\w+\]\]/", "", path.removeprefix("assets/dyn/"))
    for category, prefixes in MEDIA_CATEGORIES:
        if rel.startswith(prefixes):
            return category
    return "other"


def changed_media(mirror, old, new):
    out = mirror._git(
        "-c", "core.quotePath=false", "diff", "--name-status", "--no-renames", "-z",
        old, new, "--", "assets/dyn",
    ).decode("utf-8")
    parts = out.split("\0")
    files = []
    for status, path in zip(parts[0::2], parts[1::2]):
        if status in ("A", "M") and path.lower().endswith(MEDIA_EXTS):
            files.append({"path": path, "status": status, "category": media_category(path)})
    files.sort(key=lambda f: (f["category"], f["path"]))
    return files


def run_media(store, old_sha=None, new_sha=None):
    with tempfile.TemporaryDirectory() as workdir:
        mirror = Mirror(workdir, ASSETS_REPO, ASSETS_BRANCH, name="assets")
        if new_sha:
            if not mirror.fetch(new_sha):
                sys.exit(f"Asset commit {new_sha} not found.")
        else:
            new_sha = mirror.last_complete()
            if new_sha is None:
                print("Media: no finished client update in the dump's recent history, skipping.")
                return
        state = store.get_json(f"{PREFIX}/media-state.json")
        if old_sha is None and state:
            old_sha = state.get("upstreamSha")
        new_state = {
            "upstreamSha": new_sha,
            "checkedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
        if old_sha is None:
            print(f"Media: no previous state, recording {new_sha[:7]} as the baseline.")
            store.put_json(f"{PREFIX}/media-state.json", new_state)
            if store.get_json(f"{MEDIA_PREFIX}/updates.json") is None:
                store.put_json(f"{MEDIA_PREFIX}/updates.json", [])
            return
        if old_sha == new_sha:
            print(f"Media: assets still at {new_sha[:7]}, nothing new.")
            return
        if not mirror.fetch(old_sha):
            print("Media: previous asset commit is gone, starting a new baseline.")
            store.put_json(f"{PREFIX}/media-state.json", new_state)
            return

        files = changed_media(mirror, old_sha, new_sha)
        if not files:
            print(f"Media: assets moved to {new_sha[:7]} with no new images.")
            store.put_json(f"{PREFIX}/media-state.json", new_state)
            return
        committed_at = mirror.commit_date(new_sha)
        uid = update_id(committed_at, new_sha)
        counts = {}
        for f in files:
            counts[f["category"]] = counts.get(f["category"], 0) + 1
        store.put_json(f"{MEDIA_PREFIX}/{uid}.json", {"upstreamSha": new_sha, "files": files})
        updates = store.get_json(f"{MEDIA_PREFIX}/updates.json") or []
        updates = [u for u in updates if u.get("id") != uid]
        updates.append(
            {
                "id": uid,
                "upstreamSha": new_sha,
                "prevUpstreamSha": old_sha,
                "committedAt": committed_at,
                "detectedAt": new_state["checkedAt"],
                "counts": dict(sorted(counts.items())),
            }
        )
        updates.sort(key=lambda u: u["committedAt"], reverse=True)
        store.put_json(f"{MEDIA_PREFIX}/updates.json", updates)
        store.put_json(f"{PREFIX}/media-state.json", new_state)
        print(f"Media: recorded {uid}: {len(files)} images {counts}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--local", metavar="DIR", help="write to DIR instead of R2")
    parser.add_argument("--server", choices=SERVERS, default="en", help="game server (default en)")
    parser.add_argument("--from", dest="old", metavar="SHA", help="previous mirror commit (default: state.json)")
    parser.add_argument("--to", dest="new", metavar="SHA", help="new mirror commit (default: mirror HEAD)")
    parser.add_argument("--media-from", dest="media_old", metavar="SHA", help="previous asset commit (default: media-state.json)")
    parser.add_argument("--media-to", dest="media_new", metavar="SHA", help="new asset commit (default: latest)")
    parser.add_argument("--only", choices=["data", "media"], help="run only one of the two parts")
    parser.add_argument("--rebuild-summaries", action="store_true", help="only (re)build summary.json for every recorded update")
    args = parser.parse_args()
    for sha in (args.old, args.new, args.media_old, args.media_new):
        if sha is not None and not re.fullmatch(r"[0-9a-f]{40}", sha):
            sys.exit(f"Not a full commit SHA: {sha!r}")

    set_server(args.server)
    if args.local:
        store = LocalStore(args.local)
    elif os.environ.get("R2_ACCOUNT_ID"):
        store = R2Store()
    else:
        sys.exit("No R2 credentials (R2_ACCOUNT_ID etc.) and no --local DIR given.")
    if args.rebuild_summaries:
        rebuild_summaries(store)
        return
    # The two parts are independent: one failing doesn't stop the other,
    # but still fails the run (so it shows up red in Actions).
    failed = False
    for part, fn, a, b in (("data", run, args.old, args.new), ("media", run_media, args.media_old, args.media_new)):
        if args.only and args.only != part:
            continue
        try:
            fn(store, a, b)
        except Exception as exc:  # noqa: BLE001 -- reported, then the run fails
            import traceback

            traceback.print_exc()
            print(f"::error::datamine {SERVER} {part} part failed: {exc}")
            failed = True
    if failed:
        sys.exit(1)


if __name__ == "__main__":
    main()
