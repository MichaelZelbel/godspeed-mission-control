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
        dates = [entry.get("date_published") for entry in json.loads(data).get("items", [])]
    else:
        root = reader._xml_fromstring(data)
        if feed["format"] == "atom":
            dates = [reader._text(entry, "atom:published") for entry in root.findall("atom:entry", reader.NS)]
        else:
            dates = [reader._text(entry, "pubDate", "{http://purl.org/dc/terms/}issued")
                     for entry in root.iter() if entry.tag in ("item", "{http://purl.org/rss/1.0/}item")]
    if len(dates) == len(feed["entries"]):
        for entry, stamp in zip(feed["entries"], dates):
            entry["published_at"] = reader.parse_date(stamp) if isinstance(stamp, str) else None
    return feed


reader.parse_feed = parse_published
sys.exit(reader.main(sys.argv[2:]))
