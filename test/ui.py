import asyncio, os
from playwright.async_api import async_playwright
T='test/'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-angle=swiftshader','--enable-unsafe-swiftshader'],proxy={'server':os.environ['HTTPS_PROXY'],'bypass':'127.0.0.1,localhost'})
        async def route(r):
            u=r.request.url
            if 'nominatim' in u: return await r.fulfill(path=T+'nominatim.json',content_type='application/json')
            if 'overpass' in u: return await r.fulfill(path=T+('overpass_trail.json' if 'around.a' in (r.request.post_data or '') else 'overpass_region.json'),content_type='application/json')
            if 'opentopomap' in u or 'tile.openstreetmap' in u or 'fonts.g' in u: return await r.abort()
            await r.continue_()
        logs=[]
        # desktop: draw an area
        page=await (await b.new_context(viewport={'width':1400,'height':860})).new_page()
        page.on('pageerror',lambda e:logs.append(f'PAGEERROR: {e}'))
        await page.route('**/*',route); await page.goto('http://127.0.0.1:8765/')
        await page.click('#drawBtn')
        box=await page.locator('#map').bounding_box()
        x0,y0=box['x']+box['width']*0.3,box['y']+box['height']*0.35
        await page.mouse.move(x0,y0);await page.mouse.down();await page.mouse.move(x0+120,y0+90,steps=8);await page.mouse.move(x0+200,y0+160,steps=8);await page.mouse.up()
        await page.wait_for_function("document.querySelector('#trails li') && document.getElementById('busy').hidden",timeout=120000)
        await page.wait_for_timeout(1500)
        print('area:',await page.text_content('#placeName'),'|',await page.text_content('#regionInfo'),'|',await page.text_content('#trailCount'))
        await page.screenshot(path=T+'u_draw.png')
        # mobile
        page2=await (await b.new_context(viewport={'width':390,'height':844},is_mobile=True,has_touch=True)).new_page()
        page2.on('pageerror',lambda e:logs.append(f'PAGEERROR m: {e}'))
        await page2.route('**/*',route); await page2.goto('http://127.0.0.1:8765/')
        await page2.fill('#q','Brunswick Mountain'); await page2.click('#searchForm button')
        await page2.wait_for_selector('.res'); await page2.click('.res >> nth=0')
        await page2.wait_for_function("document.querySelector('#trails li') && document.getElementById('busy').hidden",timeout=120000)
        await page2.click('.tabs [data-v="3d"]'); await page2.wait_for_timeout(1500)
        await page2.screenshot(path=T+'u_mobile.png')
        print('\n'.join(logs) or 'no page errors')
        await b.close()
asyncio.run(main())
