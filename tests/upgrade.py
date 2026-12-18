"""An old /app.js must never run against a newly installed page."""
from playwright.sync_api import expect, sync_playwright

from browser import URL, fixture_tiles


def check_planner(page):
    expect(page.get_by_label("Starting point", exact=True)).to_be_visible()
    expect(page.get_by_label("Destination", exact=True)).to_be_visible()
    expect(page.locator(".maplibregl-canvas")).to_be_visible()


with sync_playwright() as driver:
    browser = driver.chromium.launch(args=["--enable-unsafe-swiftshader"])
    page = browser.new_page()
    fixture_tiles(page)
    errors = []
    page.on("pageerror", lambda error: errors.append(error))

    # Keep serving the stale handler even after navigating to the real app.
    stale = "\n" * 159 + "document.getElementById('maps').onclick = () => {}"
    page.route(URL + "app.js", lambda route: route.fulfill(
        content_type="text/javascript", body=stale))
    page.route(URL + "mixed", lambda route: route.fulfill(
        content_type="text/html", body='<button>Saved trips</button><script src="/app.js"></script>'))
    page.goto(URL + "mixed")
    assert len(errors) == 1 and "onclick" in str(errors[0]) and "app.js:160" in errors[0].stack
    errors.clear()
    page.evaluate("""async stale => {
        const shell = await caches.open('pilo-shell-6')
        await shell.put('/app.js', new Response(stale))
        const maps = await caches.open('pilo-maps-v1')
        await maps.put('/packs/test', new Response('keep'))
    }""", stale)

    response = page.goto(URL)
    assert "no-store" in response.headers["cache-control"]
    check_planner(page)
    page.wait_for_function("navigator.serviceWorker.controller !== null")
    page.wait_for_function("async () => !(await caches.has('pilo-shell-6'))")
    assert page.evaluate("async () => (await caches.match('/packs/test')).text()") == "keep"
    base = page.evaluate("document.baseURI")
    assert base.startswith(URL + "ui/")
    attempts = []
    def retry_once(route):
        attempts.append(1)
        if len(attempts) == 1:
            route.fulfill(status=503, body="")
        else:
            route.fulfill(json=[["12 Green St", "Town, MI", [-84.55, 42.73]]])

    page.route("**/addresses/4344/6036", retry_once)
    assert page.evaluate("""async () => {
        const cache = await import(new URL('travel-cache.js',document.baseURI))
        return (await cache.addressTile(4344,6036))[0][0]
    }""") == "12 Green St"
    assert len(attempts) == 2
    # A previous version saved empty tiles as complete for fourteen days.
    # Populate one of those entries without changing any saved trips.
    page.route("**/addresses/4365/6528", lambda route: route.fulfill(
        json=[["5345 Example Cv", "Cumming, GA 30041", [-84.06755, 34.30528]]]))
    assert page.evaluate("""async () => {
        const cache = await import(new URL('travel-cache.js',document.baseURI))
        await cache.inventory()
        const db = await new Promise(resolve=>{
            indexedDB.open('pilo-travel').onsuccess=e=>resolve(e.target.result)
        })
        await new Promise(resolve=>{
            const tx=db.transaction('index','readwrite')
            const key='addresses/4365/6528'
            tx.objectStore('index').put({key, prefixes:[], used:Date.now(),size:128},key)
            tx.oncomplete=resolve
        })
        db.close()
        return (await cache.addressTile(4365,6528))[0][0]
    }""") == "5345 Example Cv"
    page.context.set_offline(True)
    page.reload()
    check_planner(page)
    page.get_by_label("Destination", exact=True).fill("5345 Example Cove, Cumming Georgia 30041")
    expect(page.locator("#results button").first).to_contain_text("5345 Example Cv")
    assert page.evaluate("document.baseURI") == base
    assert not errors, errors
    browser.close()
    print("Recovered from stale app.js and restarted offline with the saved map intact.")
