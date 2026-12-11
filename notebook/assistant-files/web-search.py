import json
import sys

# ONE NEWS SEARCH OF THE MORNING BRIEF, with Hermes's own web search (2.0.0-beta.44, ticket 12, #1460).
#
# The brief's search sources (notebook/core/brief-world.mjs, searchSource) run this with the Python
# Hermes runs on, the way assistant-files/chat-options.py is run: Hermes's own folder is the first
# argument and goes first on Python's path. It reads {"query": ..., "limit": ...} on its input and
# prints one line of JSON:
#
#   {"ok": true, "backend": <the search service Hermes is set to, or null>, "own_key": <bool>,
#    "answer": <web_search_tool's own answer>}
#   {"ok": false, "error": <one sentence>}      when Hermes's web search could not be loaded
#
# web_search_tool (tools/web_tools.py, Hermes v1.0.0) searches with the service named in Hermes's
# config (web.search_backend, else web.backend), else the first one it finds a key for, else keyless,
# rotating over the free tiers of several services. Its answer is {"success": true, "data": {"web":
# [{"title", "url", "description", "position"}]}}, or {"success": false, "error": ...} when the service
# (or every service of the free ring) refused, or {"error": ...} when it failed on its own.
#
# own_key says whether that named service runs on the person's own key (or their own SearXNG or
# Firecrawl), which lets the brief search more often in a day. Only whether a key is set is read,
# never the key. The query is the area's phrasing and nothing else.

# The services a person can have their own key for, and where Hermes keeps it.
OWN_KEYS = {
    'tavily': ('TAVILY_API_KEY',),
    'perplexity': ('PERPLEXITY_API_KEY',),
    'exa': ('EXA_API_KEY',),
    'parallel': ('PARALLEL_API_KEY',),
    'keenable': ('KEENABLE_API_KEY',),
    'firecrawl': ('FIRECRAWL_API_KEY', 'FIRECRAWL_API_URL'),
    'brave-free': ('BRAVE_SEARCH_API_KEY',),
    'searxng': ('SEARXNG_URL',),
}


def say(value):
    sys.stdout.write(json.dumps(value) + '\n')
    sys.stdout.flush()


def service(web_tools):
    try:
        name = web_tools._configured_backend('search_backend') or web_tools._configured_backend('backend')
        names = OWN_KEYS.get(name, ())
        return (name or None), any(web_tools._has_env(key) for key in names)
    except Exception:
        return None, False


def main():
    if len(sys.argv) > 1 and sys.argv[1]:
        sys.path.insert(0, sys.argv[1])
    try:
        import hermes_bootstrap  # noqa: F401
    except Exception:
        pass
    try:
        request = json.loads(sys.stdin.read() or '{}')
        query = str(request.get('query') or '').strip()
        limit = int(request.get('limit') or 20)
    except Exception:
        say({'ok': False, 'error': 'The search was asked for in a form this helper does not read.'})
        return 2
    try:
        from tools import web_tools
    except Exception as exc:
        say({'ok': False, 'error': "Hermes's web search could not be loaded (" + type(exc).__name__ + ').'})
        return 3
    backend, own_key = service(web_tools)
    try:
        answer = json.loads(web_tools.web_search_tool(query, limit))
    except Exception as exc:
        answer = {'success': False, 'error': 'The web search failed (' + type(exc).__name__ + ').'}
    if not isinstance(answer, dict):
        answer = {'success': False, 'error': 'The web search gave an answer that could not be read.'}
    say({'ok': True, 'backend': backend, 'own_key': own_key, 'answer': answer})
    return 0


if __name__ == '__main__':
    sys.exit(main())
