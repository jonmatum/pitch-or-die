#!/usr/bin/env python3
"""
Generate screenshots of Pitch or Die for the README and hackathon submission.

Usage:
  python scripts/screenshot.py                      # uses live CloudFront URL
  python scripts/screenshot.py --url http://localhost:8765
  python scripts/screenshot.py --out docs/screenshots

Produces three images:
  01-title-screen.png   – the INSERT COIN overlay before the game starts
  02-game-active.png    – mid-round with offer, interest meter, and investor
  03-crisis-moment.png  – the BREAKING NEWS crisis banner mid-game
"""

import argparse
import os
import pathlib
import time
from playwright.sync_api import sync_playwright

DEFAULT_URL = "https://dpf6c76babhxc.cloudfront.net"
DEFAULT_OUT = pathlib.Path(__file__).parent.parent / "docs" / "screenshots"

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
        # 1. Title screen (INSERT COIN overlay)
        # ------------------------------------------------------------------ #
        page.goto(url)
        page.wait_for_load_state("networkidle")
        page.wait_for_timeout(800)
        path1 = out / "01-title-screen.png"
        page.screenshot(path=str(path1), full_page=False)
        print(f"saved {path1}")

        # ------------------------------------------------------------------ #
        # 2. Active game – mid-round with a pitch typed in
        # ------------------------------------------------------------------ #
        page.click("#start-btn")
        page.wait_for_timeout(2800)   # let the investor deliver the opening line

        page.fill(
            "#pitch-input",
            "We have 800,000 paying users at $12 monthly subscription. "
            "Revenue is growing 60% month over month with 12 enterprise contracts signed.",
        )
        page.press("#pitch-input", "Enter")
        page.wait_for_timeout(1800)

        path2 = out / "02-game-active.png"
        page.screenshot(path=str(path2), full_page=False)
        print(f"saved {path2}")

        # ------------------------------------------------------------------ #
        # 3. Crisis moment – click the crisis button
        # ------------------------------------------------------------------ #
        page.click("#crisis-btn")
        page.wait_for_timeout(600)    # let the banner animate in

        path3 = out / "03-crisis-moment.png"
        page.screenshot(path=str(path3), full_page=False)
        print(f"saved {path3}")

        browser.close()

    print(f"\nAll screenshots saved to {out}")
    return [path1, path2, path3]


if __name__ == "__main__":
    args = parse_args()
    take_screenshots(args.url, pathlib.Path(args.out))
