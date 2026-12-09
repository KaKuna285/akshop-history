"""Readable summary of one EN game-data update, for /datamine/update/.

datamine.py diffs every changed table row by row; this picks out what a
person reading "what's new" cares about and resolves ids into names, using
the new tables. The result is a small JSON file per update
(datamine/en/updates/<id>/summary.json):

    {"operators": [...], "skins": [...], "banners": [...], "events": [...],
     "enemies": [...], "items": [...], "balance": [...]}

Each section is a list (empty when the update has none). Images are not
resolved here: the page matches them by file name against the media list
of the same client update (see js/datamine-update.js).

Inputs: `diffs` = {table: diff} as datamine.diff_table() makes them, and
`table(name)` = the new version of a table (only called for the lookup
tables below, and only when needed).
"""

import re

# How many changed fields to list per operator/skill before "and N more".
MAX_BALANCE_CHANGES = 40


def _tier(value):
    """"TIER_6" -> 6 (rarity), anything else unchanged."""
    if isinstance(value, str):
        m = re.fullmatch(r"TIER_(\d+)", value)
        if m:
            return int(m.group(1))
    return value


def _text(value):
    """Game text without its rich-text tags (<color=...>, <@ba.kw>, ...)."""
    if not isinstance(value, str):
        return value
    return re.sub(r"</?[@$A-Za-z][^>]*>", "", value).strip()


def _rows(diff, kind, prefix=""):
    """(key-without-prefix, row) for one kind of row change under a prefix."""
    out = []
    for key, value in (diff or {}).get(kind, {}).items():
        if prefix and not key.startswith(prefix):
            continue
        out.append((key[len(prefix):], value))
    return out


def operators(diffs):
    result = []
    for char_id, row in _rows(diffs.get("character_table"), "added"):
        if not char_id.startswith("char_") or row.get("profession") in ("TOKEN", "TRAP"):
            continue
        result.append(
            {
                "id": char_id,
                "name": row.get("name"),
                "appellation": row.get("appellation"),
                "rarity": _tier(row.get("rarity")),
                "profession": row.get("profession"),
                "subProfessionId": row.get("subProfessionId"),
                "nationId": row.get("nationId"),
                "itemUsage": _text(row.get("itemUsage")),
            }
        )
    return sorted(result, key=lambda o: (-(o["rarity"] or 0) if isinstance(o["rarity"], int) else 0, o["name"] or ""))


def skins(diffs, char_names):
    result = []
    for skin_id, row in _rows(diffs.get("skin_table"), "added", "charSkins/"):
        display = row.get("displaySkin") or {}
        char_id = row.get("charId")
        # Operators only: summons/tokens (not in character_table) and
        # entries without a display skin are internal.
        if not display or not str(char_id).startswith("char_") or char_id not in char_names:
            continue
        result.append(
            {
                "id": skin_id,
                "charId": char_id,
                "charName": char_names.get(char_id) or display.get("modelName"),
                # Default outfits have no name: "...#1" is the base art,
                # "...#2" the Elite 2 promotion art.
                "name": display.get("skinName")
                or {"#1": "Base art", "#2": "Elite 2 art"}.get(skin_id[-2:], display.get("skinGroupName")),
                "series": display.get("skinGroupName"),
                "isDefault": not display.get("skinName"),
                "drawers": display.get("drawerList") or [],
                "content": _text(display.get("content")),
                "portraitId": row.get("portraitId"),
                "avatarId": row.get("avatarId"),
            }
        )
    return sorted(result, key=lambda s: (s["isDefault"], s["series"] or "", s["charName"] or ""))


def banners(diffs):
    result = []
    for pool_id, row in _rows(diffs.get("gacha_table"), "added", "gachaPoolClient/"):
        result.append(
            {
                "id": pool_id,
                "name": row.get("gachaPoolName"),
                "summary": _text(row.get("gachaPoolSummary")),
                "ruleType": row.get("gachaRuleType"),
                "openTime": row.get("openTime"),
                "endTime": row.get("endTime"),
            }
        )
    return sorted(result, key=lambda b: (b["openTime"] or 0, b["id"]))


def events(diffs):
    act = diffs.get("activity_table")
    stage_diff = diffs.get("stage_table")
    new_stages = [row for _, row in _rows(stage_diff, "added", "stages/")]

    def stage_count(act_id):
        return sum(
            1
            for s in new_stages
            if str(s.get("zoneId") or "").startswith(act_id + "_") or str(s.get("stageId") or "").startswith(act_id + "_")
        )

    result = []
    for act_id, row in _rows(act, "added", "basicInfo/"):
        result.append(
            {
                "id": act_id,
                "name": row.get("name"),
                "type": row.get("type"),
                "displayType": row.get("displayType"),
                "isRerun": bool(row.get("isReplicate")),
                "startTime": row.get("startTime"),
                "endTime": row.get("endTime"),
                "rewardEndTime": row.get("rewardEndTime"),
                "newStages": stage_count(act_id),
                "status": "new",
            }
        )
    # Existing events whose dates moved (often a rerun being scheduled).
    for act_id, changes in _rows(act, "changed", "basicInfo/"):
        moved = {c["path"][0]: c for c in changes if c["path"] and c["path"][0] in ("startTime", "endTime")}
        if not moved:
            continue
        result.append(
            {
                "id": act_id,
                "name": None,  # filled in from the new table below
                "status": "rescheduled",
                "startTime": moved.get("startTime", {}).get("new"),
                "endTime": moved.get("endTime", {}).get("new"),
                "oldStartTime": moved.get("startTime", {}).get("old"),
                "oldEndTime": moved.get("endTime", {}).get("old"),
                "newStages": stage_count(act_id),
            }
        )
    return result


def enemies(diffs):
    result = []
    for enemy_id, row in _rows(diffs.get("enemy_handbook_table"), "added", "enemyData/"):
        result.append(
            {
                "id": enemy_id,
                "name": row.get("name"),
                "index": row.get("enemyIndex"),
                "level": row.get("enemyLevel"),
                "description": _text(row.get("description")),
                "hidden": bool(row.get("hideInHandbook")),
            }
        )
    return sorted(result, key=lambda e: (e["hidden"], e["index"] or "", e["id"]))


def items(diffs):
    result = []
    for item_id, row in _rows(diffs.get("item_table"), "added", "items/"):
        result.append(
            {
                "id": item_id,
                "name": row.get("name"),
                "rarity": _tier(row.get("rarity")),
                "iconId": row.get("iconId"),
                "classifyType": row.get("classifyType"),
                "usage": _text(row.get("usage")),
            }
        )
    return sorted(result, key=lambda i: i["id"])


# --- balance changes ---------------------------------------------------------

_SKIP_FIELD = re.compile(r"(Time|Ts|sortId|Index|index)$")


def _numeric_change(c):
    old, new = c.get("old"), c.get("new")
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)  # noqa: E731
    if not (num(old) and num(new)):
        return False
    return not any(isinstance(p, str) and _SKIP_FIELD.search(p) for p in c["path"])


def _char_label(path):
    # phases[2].attributesKeyFrames[1].data.atk -> "E2 max atk"
    if len(path) >= 6 and path[0] == "phases" and path[2] == "attributesKeyFrames" and path[4] == "data":
        level = "max" if path[3] == 1 else "base"
        return f"E{path[1]} {level} {path[5]}"
    return _generic_label(path)


def _skill_label(path, new_row):
    # levels[6].blackboard[0].value -> "Lv7 atk" (the blackboard key's name)
    if len(path) >= 2 and path[0] == "levels" and isinstance(path[1], int):
        lv = path[1]
        level = f"Lv{lv + 1}" if lv < 7 else f"M{lv - 6}"
        rest = path[2:]
        if len(rest) >= 3 and rest[0] == "blackboard" and isinstance(rest[1], int) and rest[2] == "value":
            try:
                key = new_row["levels"][lv]["blackboard"][rest[1]]["key"]
            except (KeyError, IndexError, TypeError):
                key = f"blackboard[{rest[1]}]"
            return f"{level} {key}"
        return f"{level} {_generic_label(rest)}"
    return _generic_label(path)


def _generic_label(path):
    out = ""
    for p in path:
        out += f"[{p}]" if isinstance(p, int) else (f".{p}" if out else str(p))
    return out


def balance(diffs, table):
    result = []
    char_diff = diffs.get("character_table")
    skill_diff = diffs.get("skill_table")
    if not ((char_diff and char_diff.get("changed")) or (skill_diff and skill_diff.get("changed"))):
        return result
    chars = table("character_table") or {}
    skill_owner = {}
    for char_id, row in chars.items():
        for s in row.get("skills") or []:
            if s.get("skillId"):
                skill_owner.setdefault(s["skillId"], char_id)

    def add(kind, row_id, name, owner, changes):
        changes = [c for c in changes if _numeric_change(c)]
        if not changes:
            return
        entry = {
            "kind": kind,
            "id": row_id,
            "name": name,
            "charId": owner,
            "charName": (chars.get(owner) or {}).get("name") if owner else None,
            "changes": changes[:MAX_BALANCE_CHANGES],
        }
        if len(changes) > MAX_BALANCE_CHANGES:
            entry["more"] = len(changes) - MAX_BALANCE_CHANGES
        result.append(entry)

    for char_id, changes in _rows(char_diff, "changed"):
        if not char_id.startswith("char_"):
            continue
        for c in changes:
            c["label"] = _char_label(c["path"])
        add("operator", char_id, (chars.get(char_id) or {}).get("name"), char_id, changes)

    if skill_diff and skill_diff.get("changed"):
        skills = table("skill_table") or {}
        for skill_id, changes in _rows(skill_diff, "changed"):
            row = skills.get(skill_id) or {}
            for c in changes:
                c["label"] = _skill_label(c["path"], row)
            levels = row.get("levels") or [{}]
            add("skill", skill_id, levels[0].get("name"), skill_owner.get(skill_id), changes)
    return result


# --- all ---------------------------------------------------------------------


def build_summary(diffs, table):
    """diffs: {table: diff}; table(name): the new version of a table."""
    char_names = {}
    if diffs.get("skin_table") or diffs.get("character_table"):
        chars = table("character_table") or {}
        char_names = {k: v.get("name") for k, v in chars.items() if isinstance(v, dict)}
    summary = {
        "operators": operators(diffs),
        "skins": skins(diffs, char_names),
        "banners": banners(diffs),
        "events": events(diffs),
        "enemies": enemies(diffs),
        "items": items(diffs),
        "balance": balance(diffs, table),
    }
    if any(e["name"] is None for e in summary["events"]):
        acts = (table("activity_table") or {}).get("basicInfo", {})
        for e in summary["events"]:
            if e["name"] is None:
                info = acts.get(e["id"]) or {}
                e["name"] = info.get("name")
                e["isRerun"] = bool(info.get("isReplicate"))
                e["displayType"] = info.get("displayType")
    return summary
