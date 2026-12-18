"""Check offline cold launches, touch interaction, and mocked foreground GPS."""
from playwright.sync_api import sync_playwright, expect
from browser import choose_trip

with sync_playwright() as driver:
    browser = driver.chromium.launch()
    context = browser.new_context(viewport={"width":390,"height":844},
        is_mobile=True, has_touch=True, device_scale_factor=3,
        geolocation={"longitude":-84.394774,"latitude":33.763078,"accuracy":5},
        permissions=["geolocation"])
    page = context.new_page()
    errors = []
    page.on("pageerror",lambda e: errors.append(str(e)))
    page.goto("http://127.0.0.1:4317")
    start = page.locator("#start")
    choose_trip(page)
    expect(start).to_be_enabled(timeout=20000)
    page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
    page.wait_for_function("navigator.serviceWorker.controller!==null")
    page.wait_for_function("document.querySelector('#basemap').width>300")
    page.locator("#grip").tap()
    expect(start).to_be_hidden()
    client=context.new_cdp_session(page)
    client.send("Emulation.setCPUThrottlingRate",{"rate":4})
    before=page.locator(".origin").bounding_box()["x"]
    for i in range(13):
        client.send("Input.dispatchTouchEvent",{"type":"touchStart" if i==0 else "touchMove",
            "touchPoints":[{"x":80+10*i,"y":180}]})
    client.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
    page.wait_for_timeout(250)
    assert page.locator(".origin").bounding_box()["x"]-before>100
    for i in range(10):
        client.send("Input.dispatchTouchEvent",{"type":"touchStart" if i==0 else "touchMove",
            "touchPoints":[{"x":135-i*5,"y":220,"id":1},{"x":225+i*5,"y":220,"id":2}]})
    client.send("Input.dispatchTouchEvent",{"type":"touchEnd","touchPoints":[]})
    client.send("Emulation.setCPUThrottlingRate",{"rate":1})
    page.locator("#grip").tap()
    # Use Chromium's geolocation for the first fix, then stream a controlled
    # sequence without resetting the browser's location service on each fix.
    page.evaluate("""() => {
        navigator.geolocation.watchPosition = callback => { window.fix = callback; return 7 }
        navigator.geolocation.clearWatch = () => { window.fix = null }
    }""")
    start.tap()
    page.get_by_text("Use my location",exact=True).tap()
    expect(page.locator("#end")).to_be_visible()
    expect(page.locator(".moving")).to_be_visible()
    page.wait_for_timeout(500)
    car=page.locator(".moving").bounding_box()
    assert 125<car["x"]<235 and 120<car["y"]<510
    expect(page.locator("#maneuver")).to_be_visible()
    expect(page.locator("#eta")).not_to_be_empty()
    for i in range(4):
        page.evaluate("coords => window.fix({coords})",{"longitude":-84.403,"latitude":33.772+i*0.0001,"accuracy":5})
        page.wait_for_timeout(230)
    expect(page.locator("#toast")).to_have_text("Route updated from your location.")
    page.locator("#end").tap()
    expect(start).to_be_enabled()
    for name,state,origin,dest in [
        ("Washington","DC","Union Station","Lincoln Memorial"),
        ("Honolulu","HI","Honolulu Zoo","Ala Moana Center"),
        ("Decatur","GA","Oakhurst Park","Agnes Scott College"),
        ("Savannah","GA","Forsyth Park","Ellis Square"),
        ("Atlanta","GA","Georgia Aquarium","Piedmont Park")]:
        page.locator("#region").tap()
        page.locator("#dialogBody button").filter(has_text=name).first.tap()
        expect(page.locator("#city")).to_have_text(name+", "+state,timeout=15000)
        choose_trip(page,origin,dest)
        expect(start).to_be_enabled(timeout=20000)
        print(name, page.locator("#routes").inner_text().splitlines()[:3],flush=True)
    context.set_offline(True)
    page.reload()
    expect(page.locator("#stops input").first).to_be_visible(timeout=15000)
    page.locator("#new").tap()
    page.get_by_label("Starting point").fill("225 Baker St")
    page.locator("#results button").first.tap()
    page.get_by_label("Destination",exact=True).fill("Fox Theatre")
    page.locator("#results button").first.tap()
    expect(start).to_be_enabled()
    page.locator("#region").tap()
    page.locator("#dialogBody button").filter(has_text="Decatur").first.tap()
    expect(page.locator("#city")).to_have_text("Decatur, GA")
    choose_trip(page,"Oakhurst Park","Agnes Scott College")
    expect(start).to_be_enabled(timeout=15000)
    assert not errors,errors
    browser.close()
    print("Offline reload, regions, touch and GPS passed.")
