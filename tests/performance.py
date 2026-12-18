"""Repeatable input-to-animation-frame benchmark. Run against a release build."""
from playwright.sync_api import sync_playwright, expect
from browser import choose_trip

DRAG = """async () => {
 const map = document.querySelector('#map')
 const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
 const fire = (type,x) => map.dispatchEvent(new PointerEvent(type,{pointerId:1, clientX:x,clientY:130}))
 map.setPointerCapture = () => {}
 const deltas = []
 let time = await frame()
 const start = document.querySelector('.origin').getBoundingClientRect().x
 fire('pointerdown',160)
 for (let i=1;i<=40;i++){
   fire('pointermove',160+i*3)
   const next = await frame()
   deltas.push(next-time)
   time = next
 }
 fire('pointerup',280)
 const end = document.querySelector('.origin').getBoundingClientRect().x
 deltas.sort((a,b)=>a-b)
 return {median:deltas[20],p95:deltas[37],max:deltas[39],moved:Math.round(end-start)}
}"""

with sync_playwright() as driver:
    browser = driver.chromium.launch()
    for width, height, density in [(390,844,3),(1440,900,1)]:
        page = browser.new_page(viewport=dict(width=width,height=height), device_scale_factor=density)
        page.on("pageerror", lambda error: print(str(error)))
        page.goto("http://127.0.0.1:4317")
        choose_trip(page)
        expect(page.locator("#start")).to_be_enabled(timeout=20000)
        page.wait_for_timeout(1200)
        print(width, page.evaluate(DRAG),flush=True)
        page.close()
    browser.close()
