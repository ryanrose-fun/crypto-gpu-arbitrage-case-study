"""Offline analysis of rounded aggregate counters. No external dependencies."""
from decimal import Decimal as D
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent


def summary(data):
    counts = [data[k] for k in ("bids", "rentals", "with_shares", "sustained")]
    if not counts[0] or any(type(n) is not int or n < 0 for n in counts):
        raise ValueError("Expected nonnegative counts and at least one bid")
    if counts != sorted(counts, reverse=True):
        raise ValueError("Stages must be nested")
    confirmed, pending, paid, price, spend = (
        D(data[k]) for k in ("confirmed_prl", "pending_prl", "paid_prl",
                             "bid_usd", "spent_usd")
    )
    if min(confirmed, pending, price) < 0 or spend <= 0 or paid != 0:
        raise ValueError("This snapshot model requires positive spend and no payouts")
    total = confirmed + pending
    if total <= 0:
        raise ValueError("Break-even price requires some rewards")
    value = total * price
    early = data["interim"]
    earlier_price = D(early["bid_usd"])
    earlier_value = D(early["total_prl"]) * earlier_price
    earlier_spend = D(early["spent_usd"])
    if min(earlier_price, earlier_spend) <= 0:
        raise ValueError("Invalid interim price or spend")
    return {
        "interim_net": earlier_value - earlier_spend,
        "interim_roi": (earlier_value / earlier_spend - 1) * 100,
        "price_change": (price / earlier_price - 1) * 100,
        "constant_price_roi": (total * earlier_price / spend - 1) * 100,
        "repricing_usd": total * (price - earlier_price),
        "stages": counts,
        "rates": [D(n) * 100 / counts[0] for n in counts],
        "total": total,
        "value": value,
        "net": value - spend,
        "roi": (value / spend - 1) * 100,
        "confirmed_net": confirmed * price - spend,
        "break_even": spend / total,
    }


def chart(report):
    labels = ("Bids submitted", "Rentals started", "Accepted shares*", "Held 5+ minutes")
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 334" role="img">',
           '<title>From 2,958 bids to 33 sustained rentals</title>',
           '<rect width="900" height="334" rx="14" fill="#0b1724"/>',
           '<g font-family="system-ui,sans-serif" fill="#ebf4fb" font-size="18">',
           '<text x="30" y="44" font-size="24" font-weight="bold">How far did each bid get?</text>',
           '<text x="870" y="44" text-anchor="end" fill="#a7c4d8">Share of bids</text>']
    for i, (label, n, pct) in enumerate(zip(labels, report["stages"], report["rates"])):
        y = 93 + i * 54
        color = "#ffca77" if i == 3 else "#4ad7bf"
        svg.extend([
            f'<text x="30" y="{y}">{label}</text>',
            f'<rect x="215" y="{y-16}" width="440" height="17" fill="#24394a"/>',
            f'<rect x="215" y="{y-16}" width="{pct*D("4.4"):.2f}" height="17" fill="{color}"/>',
            f'<text x="751" y="{y}" text-anchor="end">{n:,}</text>',
            f'<text x="870" y="{y}" text-anchor="end" fill="{color}">{pct:.2f}%</text>'])
    svg.append('<text x="30" y="308" fill="#a7c4d8" font-size="16">* Rentals with at least one accepted share. Repeated bids count separately.</text></g></svg>')
    return "\n".join(svg) + "\n"


def waterfall(report):
    start, end = report["interim_net"], report["net"]
    fixed = end - report["repricing_usd"]
    bars = [
        ("Interim profit", 0, start, "#4ad7bf"),
        ("GPU shortfall", start, fixed, "#ffca77"),
        ("PRL price drop", fixed, end, "#ff927d"),
        ("Final loss", 0, end, "#ff647d"),
    ]
    scale = 260 / (max(start, fixed, end, 0) - min(start, fixed, end, 0))
    def y(value):
        return 116 + (max(start, fixed, end, 0) - value) * scale

    svg = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 450" role="img">',
        '<title>Estimated mining profit in US cents, including pending rewards</title>',
        '<rect width="900" height="450" rx="14" fill="#0b1724"/>',
        '<g font-family="system-ui,sans-serif" fill="#ebf4fb" text-anchor="middle">',
        '<text x="450" y="40" font-size="25" font-weight="700">Where the mining profit went</text>',
        '<text x="450" y="72" font-size="17" fill="#a7c4d8">Estimated net in US cents · Includes pending rewards</text>',
        f'<path d="M55 {y(0):.2f} H875" stroke="#a7c4d8"/>',
        f'<text x="31" y="{y(0)+6:.2f}" font-size="17">0¢</text>',
    ]
    for i, (label, a, b, color) in enumerate(bars):
        x = 148 + 202*i
        top, bottom = sorted((y(a), y(b)))
        if i < 3:
            svg.append(f'<path d="M{x+75} {y(b):.2f} h52" stroke="#a7c4d8" stroke-dasharray="5 4"/>')
        svg.extend([
            f'<rect x="{x-75}" y="{top:.2f}" width="150" height="{bottom-top:.2f}" fill="{color}"/>',
            f'<text x="{x}" y="{(top+bottom)/2+8:.2f}" font-size="23" font-weight="700" fill="#0b1724">{(b-a)*100:+.2f}¢</text>',
            f'<text x="{x}" y="416" font-size="19" font-weight="600">{label}</text>',
        ])
    return "\n".join(svg + ["</g></svg>"]) + "\n"


if __name__ == "__main__":
    data = json.loads((ROOT / "results.json").read_text())
    report = summary(data)
    for key, value in report.items():
        print(key, [f"{v:.2f}%" for v in value] if key == "rates" else value)
    (ROOT / "funnel.svg").write_text(chart(report), encoding="utf-8")
    (ROOT / "profit.svg").write_text(waterfall(report), encoding="utf-8")
