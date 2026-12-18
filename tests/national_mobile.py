"""Check automatic caching, phone GPS, follow scale and loss of connectivity without public requests."""
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

start = [-73.99, 40.75]
turn = [-73.99, 40.752]
end = [-73.98, 40.752]
requests = []
external = []
tiles = []


def mock(request):
    url = urlsplit(request.request.url)
    if url.path.startswith("/addresses/"):
        tiles.append(url.path)
        request.fulfill(json=[["31 Broadway", "New York, NY 10001", end]])
    elif url.path.startswith("/tiles/limits/"):
        tiles.append(url.path)
        request.fulfill(json=[[30, [start, turn]]])
    elif url.path.startswith(("/tiles/", "/glyphs/")):
        tiles.append(url.path)
        request.fulfill(status=200, body=b"", content_type="application/x-protobuf")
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
                                       steps=[dict(index=1, street="34th St", modifier="right",
                                                   lanes=[dict(valid=False, indications=["straight"]),
                                                          dict(valid=True, indications=["right"])])],
                                       meters=1065, seconds=210)])
    else:
        request.continue_()


with sync_playwright() as driver:
    browser = driver.chromium.launch(args=["--enable-unsafe-swiftshader"])
    context = browser.new_context(viewport={"width": 390, "height": 844}, has_touch=True,
        is_mobile=True, permissions=["geolocation"],
        geolocation={"latitude": start[1], "longitude": start[0], "accuracy": 5})
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.route("**/*", mock)
    page.goto("http://127.0.0.1:4317/")
    expect(page.locator("#stops input")).to_have_count(2, timeout=15000)
    page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    page.wait_for_function("navigator.serviceWorker.controller!==null")
    assert not requests and not external
    page.get_by_label("Destination", exact=True).fill("New York")
    assert not requests
    page.get_by_text("Search for ",exact=False).first.tap()
    page.locator("#results button").first.tap()
    page.locator(".brand").tap()
    page.locator("#editArrival").tap()
    page.locator("#arrivalKinds").get_by_text("Parking").tap()
    page.touchscreen.tap(230, 400)
    page.wait_for_timeout(300)
    page.locator("#applyArrival").tap()
    page.locator(".brand").tap()
    expect(page.locator("#editArrival")).to_contain_text("Parking")
    page.locator("#editArrival").tap()
    page.locator("#resetArrival").tap()
    page.locator(".brand").tap()
    expect(page.locator("#editArrival")).to_have_text("Choose arrival point")
    page.emulate_media(color_scheme="dark")
    expect(page.locator("html")).to_have_attribute("data-theme", "night")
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
    expect(page.locator("#lanes .recommended")).to_have_text("→")
    page.locator("#driveSettings").tap()
    page.get_by_text("Day", exact=True).tap()
    page.get_by_label("Highlight speed above the mapped limit").check()
    page.locator("#close").tap()
    expect(page.locator("html")).to_have_attribute("data-theme", "day")
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:4,speed:16}})", start)
    expect(page.locator("#mph")).to_have_text("36")
    expect(page.locator("#limit strong")).to_have_text("30")
    expect(page.locator("#speed")).to_have_class("over")
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:95,speed:16}})", start)
    expect(page.locator("#turnDistance")).to_have_text("Weak GPS")
    expect(page.locator("#speed")).to_be_hidden()
    expect(page.locator("#lanes")).to_be_hidden()
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:4,speed:16}})", start)
    expect(page.locator("#speed")).to_be_visible()
    expect(page.locator("#lanes")).to_be_visible()
    expect(page.locator("#street")).to_have_text("Turn right onto 34th St")
    assert [r["action"] for r in requests] == ["search", "route"]
    expect(page.locator("#driveCache")).to_have_text("Map saved offline", timeout=10000)
    assert not external and any(path.startswith("/tiles/14/") for path in tiles)
    coverage = page.evaluate("""async () => {
        const cache = await import(new URL('travel-cache.js',document.baseURI))
        const [item] = await cache.trips()
        return {keys:item.assets, ready:(await cache.inventory()).rows[0].ready}
    }""")
    assert coverage["ready"] and {"/" + key for key in coverage["keys"]} <= set(tiles), (coverage, tiles)
    assert any(key.startswith("tiles/buildings/") for key in coverage["keys"])
    before = len(tiles)
    page.evaluate("""async keys => {
        const cache = await import(new URL('travel-cache.js',document.baseURI))
        await Promise.all(keys.map(key=>key.startsWith('addresses/')
            ?cache.addressTile(...key.split('/').slice(1)):cache.mapResource({url:'pilo://'+key})))
    }""", coverage["keys"])
    assert not {"/" + key for key in coverage["keys"]}.intersection(tiles[before:])
    # Upcoming intermediate stops take priority over later maneuvers.
    cues = page.evaluate("""async () => {
        const { Guidance } = await import(new URL('guidance.js',document.baseURI))
        const guide = new Guidance({
            line:[[-74,40.75],[-74,40.76],[-74,40.77],[-73.99,40.77]],
            arrivals:[0,1,3],steps:[{index:2,street:'Main',modifier:'right'}]
        })
        return [0, 900, 1090, 1115].map(at => guide.directions(at))
    }""")
    assert [c["text"] for c in cues] == ["Reach stop 1"] * 3 + ["Turn right onto Main"]
    assert len({c["cue"] for c in cues}) == 4
    context.set_offline(True)
    assert page.evaluate("""async () => {
      const {addressSuggestions}=await import(new URL('addresses.js',document.baseURI))
      return (await addressSuggestions('31 Broad',()=>true))[0][0]
    }""") == "31 Broadway"
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:5}})", turn)
    expect(page.locator("#street")).to_have_text("Reach destination")
    expect(page.locator("#lanes")).to_be_hidden()
    page.evaluate("p => window.fix({coords:{longitude:p[0],latitude:p[1],accuracy:5}})", end)
    expect(page.locator("#street")).to_have_text("Arrived")
    expect(page.locator("#arrivalAddress")).to_have_text("Destination park")
    assert page.evaluate("window.fix === null")
    page.locator("#end").tap()
    expect(page.locator("#start")).to_be_enabled()
    page.reload()
    expect(page.locator("#stops input")).to_have_count(2, timeout=15000)
    page.locator("#region").tap()
    page.locator(".savedTrip").first.tap()
    expect(page.locator("#start")).to_be_enabled()
    expect(page.locator("#cacheStatus")).to_have_text("Map saved offline")
    page.locator("#start").tap()
    page.locator("dialog").get_by_text("Use my location", exact=True).tap()
    expect(page.locator("#street")).to_have_text("Turn right onto 34th St")
    assert len(requests)==2
    page.locator("#end").tap()
    page.locator("#region").tap()
    page.get_by_text("Clear saved trips and map tiles").tap()
    page.get_by_text("Clear this device", exact=True).tap()
    expect(page.locator("#toast")).to_have_text("Saved trips and tiles cleared.")
    assert not page.evaluate("""async () => {
      const {cachedAddresses}=await import(new URL('travel-cache.js',document.baseURI))
      return (await cachedAddresses('31 Broad')).length
    }""")
    assert not page.evaluate("async () => (await (await import(new URL('travel-cache.js',document.baseURI))).trips()).length")
    assert not errors, errors
    browser.close()
    print("Tile reuse, offline restart, GPS start, street-level follow and offline trip completion passed.")
