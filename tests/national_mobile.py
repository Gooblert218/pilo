"""Check consent, phone GPS, follow scale and loss of connectivity without public requests."""
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

start = [-73.99, 40.75]
turn = [-73.99, 40.752]
end = [-73.98, 40.752]
requests = []
external = []


def mock(request):
    url = urlsplit(request.request.url)
    if url.hostname == "tiles.openfreemap.org":
        external.append(url.path)
        request.fulfill(json={"version": 8, "sources": {}, "layers": [
            {"id": "land", "type": "background", "paint": {"background-color": "#eeeeee"}}]})
    elif url.hostname != "127.0.0.1":
        external.append(url.hostname)
        request.abort()
    elif url.path == "/national":
        body = request.request.post_data_json
        requests.append(body)
        if body["action"] == "search":
            request.fulfill(json=[["Destination park", "New York", end]])
        else:
            assert body["stops"] == [start, end]
            request.fulfill(json=[dict(line=[start, turn, end], arrivals=[0, 2], order=[0, 1],
                                       steps=[dict(index=1, street="34th St", modifier="right")],
                                       meters=1065, seconds=210)])
    else:
        request.continue_()


with sync_playwright() as driver:
    browser = driver.chromium.launch(args=["--enable-unsafe-swiftshader"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True,
        is_mobile=True, permissions=["geolocation"], service_workers="block",
        geolocation={"latitude": start[1], "longitude": start[0], "accuracy": 5})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", mock)
    page.goto("http://127.0.0.1:4317/")
    expect(page.locator("#stops input")).to_have_count(2, timeout=15000)
    page.locator("#maps").tap()
    assert not external and not requests
    page.get_by_text("Use US map", exact=True).tap()
    expect(page.locator("#city")).to_have_text("United States")
    page.get_by_label("Destination", exact=True).fill("New York")
    assert not requests
    page.get_by_text("Search United States", exact=True).tap()
    page.locator("#results button").first.tap()
    page.get_by_text("Navigate from my location", exact=True).tap()
    page.evaluate("""() => {
        navigator.geolocation.watchPosition = cb => { window.fix = cb; return 5 }
        navigator.geolocation.clearWatch = () => { window.fix = null }
    }""")
    page.locator("dialog").get_by_text("Use my location", exact=True).tap()
    expect(page.locator("#street")).to_have_text("Turn right onto 34th St", timeout=15000)
    page.wait_for_timeout(800)
    car = page.locator(".moving").bounding_box()
    assert 115 < car["x"] < 245 and 130 < car["y"] < 530, car
    assert page.locator(".pin.end").bounding_box()["x"] - car["x"] > 1450
    expect(page.locator("#mic")).to_be_visible()
    assert [r["action"] for r in requests] == ["search", "route"]
    assert external == ["/styles/liberty"], external
    # Upcoming intermediate stops take priority over later maneuvers.
    cues = page.evaluate("""async () => {
        const { Guidance } = await import('/guidance.js')
        const guide = new Guidance({
            line:[[-74,40.75],[-74,40.76],[-74,40.77],[-73.99,40.77]],
            arrivals:[0,1,3],steps:[{index:2,street:'Main',modifier:'right'}]
        })
        return [0, 900, 1090, 1115].map(at => guide.directions(at))
    }""")
    assert [c["text"] for c in cues] == ["Reach stop 1"] * 3 + ["Turn right onto Main"]
    assert len({c["cue"] for c in cues}) == 4
    context.set_offline(True)
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:5}})", turn)
    expect(page.locator("#street")).to_have_text("Reach destination")
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:5}})", end)
    expect(page.locator("#street")).to_have_text("Arrived")
    assert page.evaluate("window.fix === null")
    page.locator("#end").tap()
    expect(page.locator("#start")).to_be_enabled()
    assert not errors, errors
    browser.close()
    print("US opt-in, GPS start, street-level follow and offline trip completion passed.")
