"""Use Hermes's feed reader, keeping each entry's explicit publication date."""

import importlib.util
import json
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("hermes_feed_reader", sys.argv[1])
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)
parse_feed = reader.parse_feed


def parse_published(data, content_type=""):
    feed = parse_feed(data, content_type)
    if feed["format"] == "jsonfeed":
        entries = json.loads(data).get("items", [])
        pairs = ((entry.get("url") or entry.get("external_url"), entry.get("date_published")) for entry in entries)
    else:
        root = reader._xml_fromstring(data)
        if feed["format"] == "atom":
            entries = root.findall("atom:entry", reader.NS)
            pairs = ((reader._atom_link(entry), reader._text(entry, "atom:published")) for entry in entries)
        else:
            channel = root.find("channel")
            entries = channel.iter("item") if channel is not None else root.iter("{http://purl.org/rss/1.0/}item")
            pairs = ((reader._text(entry, "link", "{http://purl.org/rss/1.0/}link"),
                      reader._text(entry, "pubDate", "{http://purl.org/dc/terms/}issued")) for entry in entries)
    dates = {}
    for link, stamp in pairs:
        if not isinstance(link, str) or not link.strip():
            continue
        key = link.strip()
        published = reader.parse_date(stamp) if isinstance(stamp, str) else None
        dates[key] = published if key not in dates or dates[key] == published else None
    for entry in feed["entries"]:
        entry["published_at"] = dates.get((entry.get("link") or "").strip())
    return feed


reader.parse_feed = parse_published
sys.exit(reader.main(sys.argv[2:]))
