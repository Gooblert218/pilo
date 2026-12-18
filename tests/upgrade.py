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
    page.context.set_offline(True)
    page.reload()
    check_planner(page)
    assert page.evaluate("document.baseURI") == base
    assert not errors, errors
    browser.close()
    print("Recovered from stale app.js and restarted offline with the saved map intact.")
