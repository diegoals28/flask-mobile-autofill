# flask-mobile-autofill

A small Flask app + JavaScript bookmarklet that **autofills participant lists into a third-party booking portal from a phone**. The operator selects a tour and date on their phone, the bookmarklet (run inside the portal's tab on a desktop browser) fetches the participants from the server and pastes them into the right fields, classifying each row as adult / reduced / free / guide based on the ticket text.

Designed for a real workflow: a guide standing at the meeting point, on a phone, who needs to push 30 names into a venue's check-in form on the office desktop without retyping anything.

## Stack

- **Flask 3** (single-file `app.py`, ~480 LOC, 14 routes)
- **PostgreSQL** in production (psycopg2) · **SQLite** locally — same code path
- **Vanilla JS bookmarklet** served as a Jinja template (no build step)
- **`requests`** for the upstream Bookings API
- **Gunicorn** + **Railway** (`Procfile`)

## Highlights

- **Two participant sources, one bookmarklet**:
  - **Tour mode** — user picks a tour + date + start time on their phone; the server pulls participants from an upstream Bookings API (with pagination + start-time filter).
  - **CSV mode** — user uploads a CSV by hand (e.g. for B2B groups not in the booking system); rows are stored under a named "group".
- **DOM-aware ticket classification** (`clasificar_booked_title`) — handles 6 languages and parses age ranges (`"6 to 17"`, `"18-24"`) to bucket each row into `adulto / ridotto / gratuito / guia`. The classifier runs both server-side (against API titles) and client-side (the bookmarklet re-checks DOM headings near each input).
- **Server-held selection** for cross-device handoff — `_current_selection` lets the phone POST a tour/date/time, and the desktop bookmarklet GET the matching participants without copy-pasting an ID. Solves a Brave Browser issue where the bookmarklet couldn't read URL params.
- **CORS-permissive by design** — `Access-Control-Allow-Origin: *` because the bookmarklet runs from any portal domain. This is intentional for a tool with no sensitive endpoints; a public-facing API would obviously narrow this.
- **Dual-backend abstraction** — same `db_execute()` adapter trick as my other Flask projects: psycopg2 ↔ sqlite3 swap with `?` → `%s` rewrite, no ORM.

## How the bookmarklet works

`templates/bookmarklet.js` is rendered with the deployed app's URL injected as a constant, so it knows where to call back. The user drags it onto their bookmarks bar once. When clicked inside the portal's tab:

1. Renders a fixed-position overlay listing the selected participants.
2. For each participant, finds the matching first-name/last-name input pair (the portal repeats them N times for N tickets).
3. Detects the surrounding heading text (`"Reduced"`, `"Free"`, `"Guide"`, etc.) and only autofills when the row's category matches the participant's category — so a guide row doesn't get pasted into a child slot.
4. Uses `setNativeValue` (bypassing the React/Vue value setter) so the portal's framework picks up the change.

## Project layout

```
app.py                  # 14 routes (admin UI, JSON API, bookmarklet endpoint)
templates/
  base.html             # layout, brand colors
  index.html            # admin: list of CSV groups
  group_detail.html     # admin: participants in a group
  mobile.html           # phone UI: pick tour/date/time or CSV group
  bookmarklet.js        # the JS dropped into the portal tab (Jinja-rendered)
requirements.txt
Procfile
```

## Setup

```bash
py -m venv .venv
source .venv/Scripts/activate          # Git Bash on Windows
pip install -r requirements.txt
cp .env.example .env                   # fill in PARTICIPANTS_API + key

py app.py                              # http://localhost:5001
```

Open `http://localhost:5001/mobile` on the phone. Drag the link at `/bookmarklet.js` into the desktop browser's bookmarks bar.

## License

MIT — see [LICENSE](LICENSE).
