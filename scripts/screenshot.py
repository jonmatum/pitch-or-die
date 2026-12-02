#!/usr/bin/env python3
"""
Generate screenshots of Pitch or Die for the README and hackathon submission.

The script plays a scripted winning attempt so every screenshot shows the best
possible game state: high offer, green interest bar, strong pivot after crisis.

Usage:
  python scripts/screenshot.py                      # uses live CloudFront URL
  python scripts/screenshot.py --url http://localhost:8765
  python scripts/screenshot.py --out docs/screenshots

Produces three images:
  01-title-screen.png   – INSERT COIN overlay before the game starts
  02-game-active.png    – strong mid-round: high offer, green interest, tool calls
  03-crisis-moment.png  – BREAKING NEWS banner with pivot already typed in
"""

import argparse
import pathlib
from playwright.sync_api import sync_playwright

DEFAULT_URL = "https://dpf6c76babhxc.cloudfront.net"
DEFAULT_OUT = pathlib.Path(__file__).parent.parent / "docs" / "screenshots"

# ---------------------------------------------------------------------------
# Winning pitch script (mirrors the guide in the README)
# Each entry is typed into the pitch box and submitted in order.
# The crisis is triggered after the second pitch so the pivot lands mid-banner.
# ---------------------------------------------------------------------------
OPENING_PITCH = (
    "Mr. Mogul, Tinder for Robots has 800,000 paying users at $12 monthly subscription. "
    "That is $9.6 million annual revenue growing 60% month over month. "
    "Our matching algorithm reduces robot downtime by 34 percent. "
    "We have 12 enterprise contracts signed and a data asset worth $50 million to manufacturers."
)

CHALLENGE_RESPONSE = (
    "Robots do not need feelings — they need compatible APIs. "
    "We charge a $500 annual enterprise license per fleet. "
    "Maintenance savings per paired robot are $2,000 a year. "
    "Our marketplace margin is 35 percent and sales are accelerating every quarter."
)

PIVOT_RESPONSE = (
    "This is exactly the opportunity we waited for. "
    "We pivot to Tinder for Robot Therapists — a premium subscription marketplace "
    "where robots pay to process their new independence. "
    "Demand spiked 400 percent in the last hour. "
    "3,000 new users and two enterprise partners signed this morning. "
    "The union just created our best revenue line yet."
)


def parse_args():
    p = argparse.ArgumentParser(description="Screenshot generator for Pitch or Die")
    p.add_argument("--url", default=DEFAULT_URL, help="Base URL of the app")
    p.add_argument("--out", default=str(DEFAULT_OUT), help="Output directory")
    return p.parse_args()


def take_screenshots(url: str, out: pathlib.Path):
    out.mkdir(parents=True, exist_ok=True)

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})

        # ------------------------------------------------------------------ #
        # 1. Title screen — INSERT COIN overlay
        # ------------------------------------------------------------------ #
        page.goto(url)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(1000)

        path1 = out / "01-title-screen.png"
        page.screenshot(path=str(path1))
        print(f"saved {path1}")

        # ------------------------------------------------------------------ #
        # 2. Active game — strong mid-round state
        #    Opening pitch hits 7 keywords → offer jumps, bar turns green
        # ------------------------------------------------------------------ #
        page.click("#start-btn")
        page.wait_for_timeout(3000)   # investor delivers opening line

        # Opening pitch — maximum keyword density
        page.fill("#pitch-input", OPENING_PITCH)
        page.press("#pitch-input", "Enter")
        page.wait_for_timeout(2200)   # investor responds, offer animates up

        # Second pitch — reinforce with more business terms
        page.fill("#pitch-input", CHALLENGE_RESPONSE)
        page.press("#pitch-input", "Enter")
        page.wait_for_timeout(2000)   # offer climbs further, bar hits green

        path2 = out / "02-game-active.png"
        page.screenshot(path=str(path2))
        print(f"saved {path2}")

        # ------------------------------------------------------------------ #
        # 3. Crisis moment — trigger crisis then immediately type the pivot
        #    so the screenshot shows the banner + pivot text together
        # ------------------------------------------------------------------ #
        page.click("#crisis-btn")
        page.wait_for_timeout(500)    # banner slides in

        # Pre-fill the pivot so the screenshot shows intent, not an empty box
        page.fill("#pitch-input", PIVOT_RESPONSE)
        page.wait_for_timeout(300)

        path3 = out / "03-crisis-moment.png"
        page.screenshot(path=str(path3))
        print(f"saved {path3}")

        browser.close()

    print(f"\nAll screenshots saved to {out}")
    return [path1, path2, path3]


if __name__ == "__main__":
    args = parse_args()
    take_screenshots(args.url, pathlib.Path(args.out))
