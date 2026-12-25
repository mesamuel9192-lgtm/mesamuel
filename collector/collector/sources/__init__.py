"""Source adapters: each returns a FetchResult of RawJob listings from one authorized source."""
from . import ashby, authorized_api, greenhouse, lever, rss, smartrecruiters


def fetch(source: dict, client, ctx):
    kind = source["kind"]
    if kind == "greenhouse":
        return greenhouse.fetch(source, client)
    if kind == "lever":
        return lever.fetch(source, client)
    if kind == "ashby":
        return ashby.fetch(source, client)
    if kind == "smartrecruiters":
        return smartrecruiters.fetch(source, client)
    if kind == "rss":
        return rss.fetch(source, client)
    if kind == "authorized_api":
        return authorized_api.fetch(source, client, ctx=ctx)
    raise ValueError(f"Unknown source kind: {kind}")
