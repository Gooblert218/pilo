"""Exercise bounded offline storage, frequent-route retention and partial downloads."""
from playwright.sync_api import sync_playwright, expect

with sync_playwright() as driver:
    browser = driver.chromium.launch(args=["--enable-unsafe-swiftshader"])
    page = browser.new_page(service_workers="block")
    page.route("**/tiles/**", lambda request: request.fulfill(status=200, body=b""))
    page.route("**/glyphs/**", lambda request: request.fulfill(status=200, body=b""))
    page.route("**/addresses/**", lambda request: request.fulfill(json=[]))
    page.goto("http://127.0.0.1:4317/")
    expect(page.locator("#stops input")).to_have_count(2)
    result = page.evaluate("""async () => {
        const cache = await import(new URL('travel-cache.js',document.baseURI))
        const style = await (await fetch(new URL('streets.json',document.baseURI))).json()
        const houses = style.layers.find(l=>l['source-layer']==='building')
        const numbers = style.layers.find(l=>l['source-layer']==='housenumber')
        const long = cache.corridor([[-122, 40], [-74, 40], [-122, 37]])
        const diagonal = cache.corridor([[-73.99,40.75],[-73.7,40.83]])
        const middle = cache.corridor([[-73.845,40.79]])
        function save(id,started=false) {
            const line = [[-74,40.75],[-73.98,40.75+id*0.0003]]
            const stops = [['A','',line[0]],['Stop '+id,'',line[1]]]
            return cache.saveTrip(stops,'car',{line},false,started,()=>{})
        }
        await save(0,true)
        await save(0,true)
        for(let i=1;i<=15;i++)await save(i)
        const rows=(await cache.inventory()).rows
        localStorage.setItem('saveTrips','off')
        await save(32)
        const after=await cache.trips()
        return {
            flat:houses.type==='fill' && !houses.maxzoom && numbers.minzoom<=17,
            bounded:long.limited && long.keys.length<=3000,
            covers:middle.keys.every(k=>diagonal.keys.includes(k)),
            count:rows.length, frequent:rows[0].stops[1][0], uses:rows[0].uses,
            disabled:!after.some(t=>t.stops[1][0]==='Stop 32'),
        }
    }""")
    assert all(result[k] for k in ("flat", "bounded", "covers", "disabled")), result
    assert result["count"] == 12 and result["frequent"] == "Stop 0" and result["uses"] == 2, result
    page.context.set_offline(True)
    result = page.evaluate("""async () => {
        localStorage.setItem('saveTrips','on')
        const cache=await import(new URL('travel-cache.js',document.baseURI))
        const line=[[-118.2,34.04],[-118.21,34.06]]
        const stops=[['New','',line[0]],['Uncached','',line[1]]]
        let status
        await cache.saveTrip(stops,'car',{line},false,false,msg=>status=msg)
        const item=(await cache.inventory()).rows.find(t=>t.stops[0][0]==='New')
        return {status,ready:item.ready}
    }""")
    assert not result["ready"] and "Partial map" in result["status"], result
    browser.close()
    print("Building visibility, cache limits, frequent routes, opt-out and partial maps passed.")
