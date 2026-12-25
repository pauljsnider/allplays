from urllib.parse import parse_qs
import json, sys, html, pathlib, email.message, base64, datetime, re
from urllib.parse import urlsplit, quote as enc
from collections import defaultdict
from pathlib import Path

d = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2])
out.mkdir(mode=0o700, parents=True, exist_ok=False)


def esc(x):
    return html.escape(str(x), quote=False)


def t(k):
    return esc(d[k])


name = t("name")
navy = "#1e1b4b"
lime = "#c7d2fe"
logo = (Path(__file__).resolve().parents[2] / "img/logo_small.png").read_bytes()
uri = "data:image/png;base64," + base64.b64encode(logo).decode()


def table(x, b="transparent", w="100%"):
    return f'<table role="presentation" width="{w}" cellspacing="0" cellpadding="0" border="0" style="width:{w};background:{b};border-collapse:collapse"><tr>{x}</tr></table>'


def cell(x, css=""):
    return f'<td style="{css}">{x}</td>'


def div(x, css=""):
    return f'<div style="{css}">{x}</div>'


def eyebrow(x):
    return div(x.upper(), "font:700 11px/1.5 Arial;letter-spacing:1.4px")


def title(x):
    return div(x, "font:bold 28px/1.09 Arial;letter-spacing:-1px;margin:10px 0 12px")


def copy(x):
    return div(x, "font:16px/1.53 Arial;margin:10px 0 16px")


def pad(x, b="white", c=navy, p="26px"):
    return table(cell(x, "padding:" + p + ";color:" + c), b)


def button(x, u, b=navy, c="white"):
    return (
        '<a href="'
        + html.escape(u)
        + '" style="display:inline-block;padding:13px 17px;border-radius:7px;text-decoration:none;background:'
        + b
        + ";color:"
        + c
        + ';font:bold 15px Arial">▶ &nbsp;'
        + x
        + "</a>"
    )


def linkbutton(x, u):
    return (
        '<a href="'
        + html.escape(u)
        + '" style="font:bold 16px Arial;color:#4338ca">'
        + x
        + "</a>"
    )


def note(x):
    return div(x, "font:13px/1.45 Arial;margin-top:10px")


def quote(x):
    return div(x, "font:italic 25px/1.25 Georgia;margin:12px 0")


mast = table(
    cell(
        f'<img src="{uri}" width="40" height="40" alt="" style="display:block;border-radius:10px">',
        "width:49px",
    )
    + cell(
        '<b style="font:bold 17px Arial;letter-spacing:-.5px">ALL PLAYS</b>',
        "color:white",
    )
    + cell(eyebrow(t("year")), "text-align:right;color:#c7d2fe")
)
games = {}
monthly = defaultdict(list)
for gid, date, opp, a, b, video in sorted(d["games"], key=lambda x: x[1]):
    if gid in games or not gid or any(type(x) != int or x < 0 for x in [a, b]):
        raise ValueError(gid)
    if video:
        raise ValueError(
            "Leave the recording field empty. Supply resolved ALL PLAYS event clips per moment."
        )
    dt = datetime.date.fromisoformat(date)
    monthly[dt.strftime("%b %y")].append(a)
    games[gid] = (dt.strftime("%b %d").replace(" 0", " "), esc(opp), a, b, video)


def link(g, profile=False):
    return (
        "https://allplays.ai/"
        + ("player" if profile else "game")
        + ".html#teamId="
        + enc(d["teamId"], safe="")
        + "&gameId="
        + enc(g, safe="")
        + ("&playerId=" + enc(d["playerId"], safe="") if profile else "")
    )


subject = d["name"] + "’s " + d["year"] + " Year in Review from ALL PLAYS"
pre = esc(d.get("preview") or d["intro"])
hero = pad(
    mast
    + div(
        eyebrow("ALL PLAYS Year in Review  /  " + t("team")),
        "margin-top:30px;color:#c7d2fe",
    )
    + div(
        t("headline"),
        "font:bold 39px/1.08 Arial;letter-spacing:-1.4px;margin:10px 0 18px",
    )
    + copy(t("intro")),
    navy,
    "white",
)
family = d.get("edition") == "family"
if family:
    if len(d["teamMoments"]) > 1:
        raise ValueError("Choose one team memory")
    personal_count = sum(len(v[4] or []) for v in d["moments"])
    team_count = sum(len(v[4] or []) for v in d["teamMoments"])
    if team_count > min(2, personal_count or 2):
        raise ValueError("Team clips crowd the player")
    if not d.get("closing") or not d.get("preview"):
        raise ValueError("Missing family edit")
    hero = pad(
        mast
        + div(
            eyebrow("Year in Review   /   " + t("team")),
            "margin-top:29px;color:#c7d2fe",
        )
        + div(
            t("headline"),
            "font:bold 37px/1.08 Arial;letter-spacing:-1.2px;margin:11px 0 14px",
        )
        + div(t("intro"), "font:18px/1.5 Arial;color:#f5f5ff"),
        navy,
        "white",
        "24px 24px 26px",
    )
seen = set()


def card(m, first=False, dark=False):
    g, h, p, cta, clips = m
    date, opp, a, b, _ = games[g]
    s = eyebrow(date + "  /  " + opp + (f"  ·  {a}–{b}" if dark else ""))
    if family:
        if not first:
            s += div(
                esc(h), "font:bold 22px/1.17 Arial;letter-spacing:-.5px;margin:9px 0"
            )
        if first and d["feature"]:
            s += div(quote(t("feature")), "color:#4338ca")
        if first:
            s += copy(t("reflection"))
        if p:
            s += copy(esc(p))
    else:
        s += (
            quote(t("feature")) + copy(t("reflection")) if first else title(esc(h))
        ) + copy(esc(p))
    for label, url in clips or []:
        if url in seen:
            raise ValueError("Repeated moment")
        seen.add(url)
        parsed = urlsplit(url)
        fields = parse_qs(parsed.query, strict_parsing=True, keep_blank_values=True)
        required = {
            "teamId": d["teamId"],
            "gameId": g,
            "replay": "true",
            "actionMode": "clip",
        }
        if (
            not url.startswith("https://allplays.ai/live-game-overlay.html?")
            or parsed.fragment
            or set(fields) != set(required) | {"action", "actionRev", "replayRev"}
            or any(len(v) != 1 for v in fields.values())
            or any(fields[k] != [v] for k, v in required.items())
            or not re.fullmatch("[A-Za-z0-9_-]{1,160}", fields["action"][0])
            or any(
                not re.fullmatch("[a-f0-9]{64}", fields[k][0])
                for k in ("actionRev", "replayRev")
            )
        ):
            raise ValueError("Invalid ALL PLAYS clip for " + g)
        s += div(
            button(
                esc(label or cta),
                url,
                lime if dark else navy,
                navy if dark else "white",
            ),
            "margin:10px 0",
        )
    if family and dark and clips:
        return pad(s, "#312e81", "white", "18px 24px 22px")
    if not family or not clips:
        s += note(
            '<a style="color:'
            + ("white" if dark else navy)
            + '" href="'
            + html.escape(link(g))
            + '">'
            + ("Read the " + date + " game report" if family else "Game report")
            + " ↗</a>"
        )
    return pad(
        s,
        "#312e81" if dark else ("white" if first else "#f3f4ff"),
        "white" if dark else navy,
        "20px 24px",
    ) + div("", "height:3px")


mom = d["moments"]
body = hero + card(mom[0], True)
if d["metrics"]:
    body += pad(
        eyebrow(name + " / Recorded stats")
        + table(
            "".join(
                cell(
                    div(esc(v), "font:bold 34px Arial;color:#4338ca")
                    + div(esc(l), "font:bold 14px Arial"),
                    "width:%.3f%%;text-align:center;vertical-align:top;padding:12px 3px"
                    % (100 / len(d["metrics"])),
                )
                for v, l in d["metrics"]
            )
        ),
        "#eef2ff",
        navy,
        "18px 20px 6px",
    )
if len(mom) > 1:
    body += ("" if family else pad(eyebrow(name + "’s season highlights"))) + "".join(
        card(m) for m in mom[1:]
    )
scores = [(a, b) for _, _, a, b, _ in games.values()]
wins = sum(a > b for a, b in scores)
ties = sum(a == b for a, b in scores)
numbers = [
    (len(scores), "Games"),
    (sum(a for a, b in scores), "Goals"),
    (sum(b == 0 for a, b in scores), "Shutouts"),
]
months = [(m, sum(v), len(v)) for m, v in monthly.items()]
peak = max(v for _, v, _ in months)
if family:
    numbers[2] = (sum(a > 0 for a, b in scores), "Games with a goal")
    if peak and len({m[-2:] for m, v, c in months}) == 1:
        months = [(m[:3], v, c) for m, v, c in months]
totals = table(
    "".join(
        cell(
            div(str(v), "font:bold 36px Arial;color:" + lime)
            + div(esc(l), "font:bold 13px/1.3 Arial"),
            "vertical-align:top;width:33%;text-align:center;color:white;padding:14px 0",
        )
        for v, l in numbers
    )
)
record = (
    f"{wins} wins &nbsp; / &nbsp; {len(scores) - wins - ties} losses &nbsp; / &nbsp; {ties} draw"
    + ("" if ties == 1 else "s")
)
stats = pad(
    eyebrow(t("team") + "  /  Team stats")
    + title("The season in numbers")
    + totals
    + div(
        record,
        "text-align:center;font:15px Arial;border-top:1px solid #5753a6;padding-top:15px",
    ),
    navy,
    "white",
)
bars = ""
for month, goals, count in months:
    bar = (
        ""
        if not goals
        else table(
            cell("&nbsp;", "height:16px;line-height:16px;font-size:1px"),
            "#ffffff" if goals == peak else "#9b9aff",
            f"{goals / max(1, peak) * 100:.2f}%",
        )
    )
    bars += table(
        cell(
            "<b>" + month + "</b>",
            "width:58px;color:white;font-size:14px;padding:8px 0",
        )
        + cell(table(cell(bar, "height:16px"), "#46439c"))
        + cell(
            str(goals), "width:30px;color:white;text-align:right;font:bold 16px Arial"
        )
        + cell(
            str(count) + (" game" if count == 1 else " games"),
            "width:65px;color:#e0e7ff;text-align:right;font:13px Arial",
        )
    )
body += (
    '<div id="teamstats">'
    + stats
    + pad(title("Goals by month") + bars + copy(t("trend")), "#312e81", "white")
    + "</div>"
)
if d["teamMoments"]:
    body += pad(
        eyebrow("Team replay" if family else "Team highlights"),
        navy,
        "white",
        "15px 24px",
    ) + "".join(card(m, dark=True) for m in d["teamMoments"])
if family:
    body += pad(
        eyebrow("Player profile")
        + div(name + "’s season on ALL PLAYS", "font:bold 23px/1.2 Arial;margin:10px 0")
        + div(
            t("profileHint")
            + " Browse Game Stats and Season Averages, or open Game Events and Video Clips for recorded plays and saved highlights.",
            "font:15px/1.5 Arial;margin-bottom:15px",
        )
        + linkbutton("Open " + name + "’s profile ↗", link(mom[0][0], True))
    )
    body += pad(
        div(t("closing"), "font:italic 22px/1.4 Georgia;color:#312e81"), "#eef2ff"
    )
else:
    body += pad(
        eyebrow("Explore " + name + "’s player profile")
        + title("Find a game you remember.")
        + copy(
            "Open Game Stats for individual matchups or Season Averages for the bigger picture. "
            + t("profileHint")
            + " Video Clips holds any saved highlights."
        )
        + button("Open " + name + "’s profile", link(mom[0][0], True), "#4338ca")
    )
    body += pad(
        eyebrow("One for the ride home") + quote("“" + t("question") + "”"), "#eef2ff"
    )
body += pad(
    note(
        "ALL PLAYS  /  Family edition · Through "
        + t("through")
        + ". Stats reflect recorded plays. Sideline notes are lightly punctuated. Clip timing is approximate. Times refer to the game clock. Replay access may require sign-in."
    )
)
page = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'
    + esc(subject)
    + '</title></head><body style="margin:0;background:#eef2ff"><div style="display:none;max-height:0;overflow:hidden">'
    + pre
    + '</div><div style="max-width:600px;margin:0 auto;background:white;font-family:Arial,sans-serif;color:'
    + navy
    + '">'
    + body
    + "</div></body></html>"
)
plain = html.unescape(
    re.sub(
        "<[^>]*>",
        "",
        re.sub(r'<a [^>]*href="([^"]+)"[^>]*>(.*?)</a>', r"\2\n\1\n", body)
        .replace("</div>", "\n")
        .replace("</td>", " "),
    )
)
plain = re.sub(
    "Goals by month.*?" + re.escape(d["trend"]),
    lambda _: (
        "Goals by month\n"
        + "".join(f"{m}: {v} goals in {c} games\n" for m, v, c in months)
        + d["trend"]
    ),
    plain,
    flags=re.S,
)
(out / "Review.html").write_text(page)
plain = re.sub(r"[ \t\xa0]+", " ", plain).strip()
msg = email.message.EmailMessage()
msg["Subject"] = subject
if d.get("sender"):
    msg["From"] = d["sender"]
msg["X-Unsent"] = "1"
msg.set_content(plain if family else html.unescape(pre) + "\n\n" + plain)
msg.add_alternative(page.replace(uri, "cid:logo@allplays.ai"), subtype="html")
msg.get_payload()[-1].add_related(
    logo,
    maintype="image",
    subtype="png",
    cid="<logo@allplays.ai>",
    disposition="inline",
)
(out / "Review.eml").write_bytes(msg.as_bytes())
