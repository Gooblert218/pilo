"""Smoke-test a running Pilo instance. Only loopback requests are allowed."""
from urllib.parse import urlsplit
from xml.etree import ElementTree

from playwright.sync_api import expect, sync_playwright

URL = "http://127.0.0.1:4317/"

def fixture_tiles(page):
    page.route("**/addresses/**", lambda r: r.fulfill(json=[]))
    # Empty protobufs are valid blank tiles. Tests never download a real map.
    for path in ("tiles", "glyphs"):
        page.route(f"**/{path}/**", lambda r: r.fulfill(status=200, body=b"",
                                                        content_type="application/x-protobuf"))


def choose_trip(page, start="Georgia Aquarium", end="Piedmont Park"):
    for label,place in [("Starting point",start),("Destination",end)]:
        page.get_by_label(label,exact=True).fill(place)
        page.locator("#results button").first.click()
    expect(page.locator("#start")).to_be_enabled(timeout=15000)


def check(page):
    errors = []
    external = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def offline(route):
        if urlsplit(route.request.url).hostname == "127.0.0.1":
            route.continue_()
        else:
            external.append(route.request.url)
            route.abort()

    page.route("**/*", offline)
    # Keep existing reports on a developer's server out of this guest session.
    page.route("**/community", lambda r: r.fulfill(json={"user": None, "reports": []}))
    fixture_tiles(page)
    page.goto(URL)
    choose_trip(page)
    start = page.locator("#start")
    expect(start).to_be_enabled(timeout=15000)
    expect(page.locator(".choice")).to_have_count(3)
    with page.expect_download() as download:
        page.locator("#export").click()
    gpx = ElementTree.parse(download.value.path())
    assert len(gpx.findall("{*}wpt")) == 2
    assert len(gpx.findall(".//{*}trkpt")) > 10
    page.get_by_text("Bike", exact=True).click()
    expect(start).to_be_enabled()
    page.get_by_text("Walk", exact=True).click()
    expect(start).to_be_enabled()
    page.get_by_text("Drive", exact=True).click()
    expect(start).to_be_enabled()
    page.get_by_text("Add stop").click()
    page.get_by_label("Stop 1", exact=True).fill("Fox Theatre")
    page.locator("#results button").first.click()
    expect(start).to_be_enabled()
    expect(page.locator(".intermediate")).to_have_count(1)
    page.get_by_text("Shortest", exact=True).click()
    page.locator("#avoid").check()
    expect(start).to_be_enabled()
    page.locator("#report").click()
    page.get_by_text("Crash", exact=True).click()
    page.locator("#map").click(position={"x": 800, "y": 390})
    expect(page.locator(".pin.report")).to_be_visible()
    expect(start).to_be_enabled()
    page.locator(".pin.report").click()
    page.get_by_text("Gone", exact=True).click()
    expect(page.locator(".pin.report")).to_have_count(0)
    expect(start).to_be_enabled()
    page.locator("#share").click()
    link = page.evaluate("navigator.clipboard.readText()")
    assert link.startswith(URL + "#")
    page.locator("#new").click()
    page.get_by_label("Starting point").fill("225 Baker St")
    page.locator("#results button").first.click()
    page.get_by_label("Destination", exact=True).fill("Ponce City Market")
    page.locator("#results button").first.click()
    expect(start).to_be_enabled()
    page.locator("#swap").click()
    expect(page.get_by_label("Starting point")).to_have_value("Ponce City Market")
    page.goto(link)
    page.reload()
    expect(start).to_be_enabled(timeout=15000)
    expect(page.get_by_label("Stop 1", exact=True)).to_have_value("Fox Theatre")
    page.set_viewport_size({"width": 390, "height": 844})
    expect(page.locator(".pin.end")).to_be_in_viewport()
    end = page.locator(".pin.end").bounding_box()
    region = page.locator("#region").bounding_box()
    assert end["y"] > region["y"] + region["height"]
    assert not errors, errors
    assert not external, external


if __name__ == "__main__":
    with sync_playwright() as driver:
        browser = driver.chromium.launch(args=["--enable-unsafe-swiftshader"])
        context = browser.new_context(permissions=["clipboard-read", "clipboard-write"])
        check(context.new_page())
        browser.close()
        print("Offline browser checks passed.")
