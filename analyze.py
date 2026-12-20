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


def loss_chart(report):
    start, end = report["interim_net"], report["net"]
    price = -report["repricing_usd"]
    decline = start - end
    shortfall = decline - price
    if not 0 < price < decline:
        raise ValueError("Chart requires two negative contributions")
    split = 40 + 820 * shortfall / decline
    def cents(amount):
        return f"{amount * 100:+.2f}¢".replace("-", "−")

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 340" role="img">
<title>Contributions to the {decline*100:.2f}¢ fall in estimated profit</title>
<rect width="900" height="340" rx="16" fill="#101923"/>
<g font-family="Segoe UI,Arial,sans-serif" fill="#f1f5f9">
<text x="40" y="48" font-size="25" font-weight="600">What drove the {decline*100:.2f}¢ decline?</text>
<text x="860" y="47" font-size="17" text-anchor="end" fill="#b5c5d5">US cents · Includes pending rewards</text>
<g font-size="21" font-weight="600">
<text x="40" y="104" fill="#ffbc72">GPU costs above rewards</text>
<text x="860" y="104" text-anchor="end" fill="#b1afff">Pearl price drop</text>
</g>
<rect x="40" y="122" width="{split-43:.2f}" height="54" rx="6" fill="#ffbc72"/>
<rect x="{split+3:.2f}" y="122" width="{857-split:.2f}" height="54" rx="6" fill="#b1afff"/>
<g fill="#101923" font-size="23" font-weight="700">
<text x="58" y="157">{cents(-shortfall)} · {shortfall/decline:.0%}</text>
<text x="842" y="157" text-anchor="end">{cents(-price)} · {price/decline:.0%}</text>
</g>
<path d="M40 211H860" stroke="#344252"/>
<g font-size="18" fill="#b5c5d5">
<text x="40" y="251">Interim profit</text>
<text x="450" y="251" text-anchor="middle">At unchanged price</text>
<text x="860" y="251" text-anchor="end">Final loss</text>
</g>
<g font-size="34" font-weight="600">
<text x="40" y="299" fill="#60dfc1">{cents(start)}</text>
<text x="450" y="299" text-anchor="middle">{cents(end+price)}</text>
<text x="860" y="299" text-anchor="end" fill="#ff8991">{cents(end)}</text>
</g>
<path d="M232 286h52l-8 -8m8 8-8 8 M616 286h52l-8 -8m8 8-8 8" fill="none" stroke="#8196ad" stroke-width="2"/>
</g></svg>
"""


if __name__ == "__main__":
    data = json.loads((ROOT / "results.json").read_text())
    report = summary(data)
    for key, value in report.items():
        print(key, [f"{v:.2f}%" for v in value] if key == "rates" else value)
    (ROOT / "funnel.svg").write_text(chart(report), encoding="utf-8")
    (ROOT / "profit.svg").write_text(loss_chart(report), encoding="utf-8")
