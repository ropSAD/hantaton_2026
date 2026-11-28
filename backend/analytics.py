"""Aggregate completed traversals. Durations in storage are seconds, in the API minutes."""


def summarize(records, hour):
    hourly = [{"hour": h, "avg": None, "count": 0} for h in range(24)]
    totals = [0] * 24
    segments = {}
    for record in records:
        h = record["hour"]
        loss = max(0, record["actual_seconds"] - record["planned_seconds"])
        totals[h] += loss
        hourly[h]["count"] += 1
        if h != hour:
            continue
        key = record["from_id"], record["to_id"]
        if key not in segments:
            segments[key] = dict(from_id=key[0], to_id=key[1], seconds=0, count=0, passes=[])
        segment = segments[key]
        segment["seconds"] += loss
        segment["count"] += 1
        segment["passes"].append(dict(trip=record["trip"], planned=record["planned_seconds"]/60,
                                      actual=record["actual_seconds"]/60))
    for item, total in zip(hourly, totals):
        if item["count"]:
            item["avg"] = total / (60 * item["count"])
    for item in segments.values():
        item["avg"] = item.pop("seconds") / (60 * item["count"])
    return {"segments": list(segments.values()), "hourly": hourly}
