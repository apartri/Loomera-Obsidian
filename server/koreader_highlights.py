"""Standalone KOReader sidecar -> highlights JSON.

Self-contained (no Flask, no nodal imports) so it is unit-testable and safe to
drop next to app.py. Walks <library>/*.sdr/metadata.epub.lua, parses the
annotations + doc_props tables, and returns a plain dict the Flask route wraps
in jsonify(). Read-only; never writes.

Identity ('id') is computed with the SAME algorithm the Obsidian plugin uses for
its merge anchor, so the two line up:
    highlight (has pos0):        sha1(datetime \\x1f pos0 \\x1f pos1)[:16]
    bookmark/note-only (no pos0): sha1(datetime \\x1f # \\x1f pageno)[:16]
"""
import hashlib
import os
import re
from datetime import datetime, timezone

_SEP = "\x1f"

# Matches  ["key"] = "string"   OR   ["key"] = <int>   (tolerant, multiline).
_KV = re.compile(r'\["(\w+)"\]\s*=\s*(?:"((?:\\.|[^"\\])*)"|(-?\d+))', re.S)


def _unescape(v: str) -> str:
    # Lua escapes plus the '\\\n' line-continuation KOReader writes in
    # multi-line fields (identifiers/keywords/description).
    v = v.replace("\\\n", "\n")
    return (
        v.replace("\\n", "\n")
        .replace('\\"', '"')
        .replace("\\'", "'")
        .replace("\\\\", "\\")
    )


def _walk_block(s: str, i: int):
    """Return (content-between-braces, index-past-closer) for the {...} at s[i]."""
    depth = 0
    in_str = False
    esc = False
    p = i
    n = len(s)
    while p < n:
        ch = s[p]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        elif ch == '"':
            in_str = True
        elif ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return s[i + 1:p], p + 1
        p += 1
    return None, p


def _kv(body: str) -> dict:
    out = {}
    for m in _KV.finditer(body):
        if m.group(2) is not None:
            out[m.group(1)] = _unescape(m.group(2))
        else:
            out[m.group(1)] = int(m.group(3))
    return out


def _doc_props(content: str) -> dict:
    i = content.find('["doc_props"]')
    if i < 0:
        return {}
    j = content.find("{", i)
    if j < 0:
        return {}
    block, _ = _walk_block(content, j)
    return _kv(block) if block is not None else {}


def _identifiers(props: dict) -> dict:
    out = {}
    for line in (props.get("identifiers") or "").split("\n"):
        if ":" in line:
            k, _, val = line.partition(":")
            out[k.strip().lower()] = val.strip()
    return out


def _annotations(content: str) -> list:
    i = content.find('["annotations"]')
    if i < 0:
        return []
    j = content.find("{", i)
    if j < 0:
        return []
    block, _ = _walk_block(content, j)
    if block is None:
        return []
    out = []
    k = 0
    while True:
        m = re.search(r"\[\d+\]\s*=\s*\{", block[k:])
        if not m:
            break
        body, end = _walk_block(block, k + m.end() - 1)
        if body is None:
            break
        out.append(_kv(body))
        # _walk_block returns an ABSOLUTE index past the closing brace, so advance
        # to it (NOT k += end, which would accumulate and skip later annotations).
        k = end
    return out


def _anchor_id(t: str, pos0: str, pos1: str, pageno) -> str:
    sig = (
        f"{t}{_SEP}{pos0}{_SEP}{pos1}"
        if pos0
        else f"{t}{_SEP}#{_SEP}{pageno}"
    )
    return hashlib.sha1(sig.encode("utf-8")).hexdigest()[:16]


def _utcnow_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _normalize_since(since_raw: str):
    """Return a 19-char 'YYYY-MM-DD HH:MM:SS' cursor, or raise ValueError."""
    since_raw = (since_raw or "").strip()
    if not since_raw:
        return None
    if since_raw.isdigit():
        return datetime.utcfromtimestamp(int(since_raw)).strftime("%Y-%m-%d %H:%M:%S")
    return since_raw.replace("T", " ")[:19]


def koreader_highlights_payload(library_dir: str, since=None, kind="all") -> dict:
    """Build the response dict. Never raises on a bad/missing library."""
    kind = (kind or "all").lower()
    try:
        since_norm = _normalize_since(since)
    except Exception:
        raise ValueError("bad since param")

    try:
        entries = sorted(os.listdir(library_dir))
    except OSError:
        return {"books": [], "count": 0, "since": since or None,
                "generated": _utcnow_iso(), "library_missing": True}

    books = []
    total = 0
    for sdr in entries:
        if not sdr.endswith(".sdr"):
            continue
        lua = os.path.join(library_dir, sdr, "metadata.epub.lua")
        if not os.path.exists(lua):
            # tolerate other extensions (metadata.pdf.lua etc.)
            alt = [f for f in os.listdir(os.path.join(library_dir, sdr))
                   if f.startswith("metadata.") and f.endswith(".lua")] \
                if os.path.isdir(os.path.join(library_dir, sdr)) else []
            if not alt:
                continue
            lua = os.path.join(library_dir, sdr, alt[0])
        try:
            with open(lua, "r", encoding="utf-8", errors="replace") as fh:
                content = fh.read()
        except OSError:
            continue

        props = _doc_props(content)
        ids = _identifiers(props)
        book_key = sdr[:-4]
        hls = []
        for a in _annotations(content):
            dt = a.get("datetime", "") or ""
            pos0 = str(a.get("pos0", "") or "")
            pos1 = str(a.get("pos1", "") or "")
            color = a.get("color", "") or ""
            drawer = a.get("drawer", "") or ""
            is_hl = bool(pos0 and color and drawer)
            hkind = "highlight" if is_hl else "bookmark"
            if kind == "highlights" and hkind != "highlight":
                continue
            if kind == "bookmarks" and hkind != "bookmark":
                continue
            if since_norm and dt and dt <= since_norm:
                continue
            pageno = a.get("pageno", 0)
            try:
                pageno = int(pageno)
            except (TypeError, ValueError):
                pageno = 0
            hls.append({
                "id": _anchor_id(dt, pos0, pos1, pageno),
                "kind": hkind,
                "text": a.get("text", "") or "",
                "note": a.get("note", "") or "",
                "color": color,
                "drawer": drawer,
                "chapter": a.get("chapter", "") or "",
                "page": str(a.get("page", "") or ""),
                "pageno": pageno,
                "pos0": pos0,
                "pos1": pos1,
                "datetime": dt,
                "updated": a.get("datetime_updated", "") or "",
            })
        if not hls:
            continue
        total += len(hls)
        books.append({
            "book": book_key,
            "title": props.get("title") or book_key,
            "authors": props.get("authors") or "",
            "uuid": ids.get("uuid", ""),
            "calibre_id": ids.get("calibre", ""),
            "series": props.get("series", "") or "",
            "series_index": props.get("series_index", "") or "",
            "language": props.get("language", "") or "",
            "identifiers": props.get("identifiers") or "",
            "highlights": hls,
        })

    return {"books": books, "count": total, "since": since or None,
            "generated": _utcnow_iso()}
