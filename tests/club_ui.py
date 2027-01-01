"""Run with python tests/club_ui.py after installing Playwright and Chromium.

Uses synthetic data only. All requests to the club API are intercepted.
"""
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

PUBLIC = Path(__file__).resolve().parents[1] / "public"
API = "https://snooker-parlor-api-v2.azurewebsites.net/**"


def run(browser):
    page = browser.new_page(reduced_motion="reduce")
    errors, writes = [], []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.set_default_timeout(5000)

    def respond(route):
        req = route.request
        headers = {
            "Access-Control-Allow-Headers": "*",
            "Access-Control-Allow-Methods": "*",
            "Access-Control-Allow-Origin": "*",
        }
        if req.method == "OPTIONS":
            return route.fulfill(status=204, headers=headers)
        if req.method == "POST":
            writes.append(req.post_data_json)
        route.fulfill(headers=headers, json={
            "parlor": {"name": "Test Club", "currency": "INR", "features": {
                "tournamentsEnabled": True, "addonsEnabled": True,
            }},
            "role": {"9876": "owner", "6543": "staff"}.get(req.headers.get("x-pin"), "player"),
            "tables": [{"id": "tbl-1", "name": "1", "hourlyRate": 350, "gameType": "Snooker"}],
            "sessions": [], "menuItems": [{"name": "Coffee", "price": 90}],
        })

    page.route(API, respond)
    page.route("https://unpkg.com/**", lambda route: route.abort())

    def click(action):
        page.locator(f'[data-action="{action}"]').first.click()

    def go(key):
        page.locator(f'nav [data-go="{key}"]').click()

    page.goto((PUBLIC / "qr.html").as_uri() + "?parlor=test-club&table=tbl-1")
    click("start")
    click("confirm")
    page.wait_for_selector("dialog[open] [data-action=start]")
    assert writes == [{"action": "start", "parlorId": "test-club", "tableId": "tbl-1"}]

    page.goto((PUBLIC / "index.html").as_uri() + "?parlor=test-club")
    page.wait_for_selector(".table-card")
    for width in (320, 360, 390, 460, 640, 768, 961, 1280, 1920):
        page.set_viewport_size({"width": width, "height": 800})
        for key in ("tables", "score", "menu", "cup", "home"):
            go(key)
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), (width, key)

    click("scan")
    page.wait_for_selector("text=Camera unavailable")
    click("close")
    click("estimate")
    assert "₹175" in page.inner_text("#total")
    click("close")
    go("score")
    click("point")
    click("frame")
    click("confirm")
    assert "1 frame" in page.inner_text(".scoreboard")
    click("undo")
    for pin in ("6543", "9876"):
        click("login")
        page.fill("[name=pin]", pin)
        page.click("form button")
        page.wait_for_selector('[data-action="lock"]')
        assert bool(page.locator('[data-go="gear"]').count()) == (pin == "9876")
        click("lock")
        page.wait_for_selector(".table-card")
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        instance = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"))
        try:
            run(instance)
            print("Club UI smoke tests passed")
        finally:
            instance.close()
