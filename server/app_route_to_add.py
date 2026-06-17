# ============================================================================
# Loomera KOReader Sync — additive, read-only endpoint for the Obsidian plugin.
#
# TWO minimal edits to the Life-Enterprise app, plus ONE new file:
#
#   (1) Copy  koreader_highlights.py  (this folder) into the repo root next to
#       app.py  (so `from koreader_highlights import ...` resolves).
#
#   (2) In app.py, add the path to the _OPEN_ROUTES set (~line 527):
#         _OPEN_ROUTES = {..., '/api/license', '/api/koreader/highlights'}
#
#   (3) In app.py, paste the route function below anywhere after
#       nightly_highlights() (~line 5393). It uses the EXISTING helpers
#       _bearer_token_ok() and _koreader_library_dir() and the already-imported
#       `request` / `jsonify`. The parser import is lazy (inside the function)
#       so there is no top-of-file import to place.
#
# It is read-only: it lists the same sidecar dir /nightly/highlights writes and
# touches no database, no other route, and no nodal indexer.
# ============================================================================


@app.route('/api/koreader/highlights', methods=['GET'])
def api_koreader_highlights():
    """Serve parsed KOReader highlights/notes as JSON for the Obsidian plugin.

    Bearer-auth'd (same SYNC_TOKEN as /nightly/*). Optional query args:
      since=<YYYY-MM-DD HH:MM:SS | epoch>  incremental cursor (returns newer)
      kind=all|highlights|bookmarks         (default all)
    """
    if not _bearer_token_ok():
        return jsonify({'error': 'Unauthorized'}), 401
    from koreader_highlights import koreader_highlights_payload
    since = request.args.get('since')
    kind = request.args.get('kind', 'all')
    try:
        payload = koreader_highlights_payload(
            _koreader_library_dir(), since=since, kind=kind)
    except ValueError:
        return jsonify({'error': 'bad since param'}), 400
    return jsonify(payload)
