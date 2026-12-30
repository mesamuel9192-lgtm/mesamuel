"""Source adapters: each returns a FetchResult of RawJob listings from one authorized source."""
from . import arbeitnow, ashby, authorized_api, greenhouse, lever, pinpoint, remoteok, rss, smartrecruiters, teamtailor, workable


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
    if kind == "workable":
        return workable.fetch(source, client)
    if kind == "teamtailor":
        return teamtailor.fetch(source, client)
    if kind == "pinpoint":
        return pinpoint.fetch(source, client)
    if kind == "remoteok":
        return remoteok.fetch(source, client)
    if kind == "arbeitnow":
        return arbeitnow.fetch(source, client)
    if kind == "rss":
        return rss.fetch(source, client)
    if kind == "authorized_api":
        return authorized_api.fetch(source, client, ctx=ctx)
    raise ValueError(f"Unknown source kind: {kind}")
