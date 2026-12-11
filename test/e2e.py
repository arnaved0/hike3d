import asyncio, json, os, sys, time
from playwright.async_api import async_playwright
T='test/'
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist'],proxy={'server':os.environ['HTTPS_PROXY'],'bypass':'127.0.0.1,localhost'})
        ctx=await b.new_context(viewport={'width':1400,'height':860},accept_downloads=True,ignore_https_errors=False)
        page=await ctx.new_page()
        logs=[]
        page.on('console',lambda m:logs.append(f'{m.type}: {m.text}'))
        page.on('pageerror',lambda e:logs.append(f'PAGEERROR: {e}'))
        async def route(r):
            u=r.request.url
            if 'nominatim' in u: return await r.fulfill(path=T+'nominatim.json',content_type='application/json')
            if 'overpass' in u:
                body=r.request.post_data or ''
                f=T+('overpass_trail.json' if 'around.a' in body else 'overpass_region.json')
                return await r.fulfill(path=f,content_type='application/json')
            if 'opentopomap' in u or 'tile.openstreetmap' in u or 'fonts.g' in u: return await r.abort()
            await r.continue_()
        await page.route('**/*',route)
        await page.goto('http://127.0.0.1:8765/')
        await page.screenshot(path=T+'s0.png')
        await page.fill('#q','Brunswick Mountain'); await page.click('#searchForm button')
        await page.wait_for_selector('.res'); await page.screenshot(path=T+'s1.png')
        await page.click('.res >> nth=0')
        await page.wait_for_selector('#trails li',timeout=120000)
        await page.wait_for_function("document.getElementById('busy').hidden",timeout=120000)
        await page.wait_for_timeout(1500); await page.screenshot(path=T+'s2.png')
        names=await page.eval_on_selector_all('#trails li b','e=>e.map(x=>x.textContent)')
        print('trails',names[:12])
        # tick Brunswick Mountain Trail + Howe Sound Crest
        for nm in ['Brunswick Mountain Trail']:
            await page.locator('#trails li',has_text=nm).first.locator('input').check()
        await page.wait_for_timeout(800); await page.screenshot(path=T+'s3.png')
        for mode in ['color','puzzle','terrain']:
            await page.click(f'#pmode [data-v={mode}]'); await page.click('#buildBtn')
            await page.wait_for_function("!document.getElementById('buildBtn').disabled",timeout=180000)
            print(mode,await page.text_content('#buildInfo'))
            await page.wait_for_timeout(800)
            if mode=='puzzle':
                await page.fill('#explode','30'); await page.dispatch_event('#explode','input')
            await page.screenshot(path=T+f's_{mode}.png')
            for f in (['3mf','stl','step'] if mode!='terrain' else ['stl']):
                async with page.expect_download(timeout=240000) as d:
                    await page.click(f'.exports [data-f=\"{f}\"]')
                dl=await d.value; path=T+'dl_'+dl.suggested_filename; await dl.save_as(path); print('  saved',dl.suggested_filename,os.path.getsize(path))
        # search a trail result
        await page.fill('#q','Brunswick trail'); await page.click('#searchForm button')
        await page.wait_for_selector('.res'); await page.click('.res >> nth=1')
        await page.wait_for_function("document.querySelector('#trails li') && document.getElementById('busy').hidden",timeout=120000)
        await page.wait_for_timeout(1500); await page.screenshot(path=T+'s4.png')
        print('trail search first item:',await page.text_content('#trails li'), await page.text_content('#placeName'))
        print('\n'.join(l for l in logs if 'error' in l.lower() or 'PAGE' in l)[:3000])
        await b.close()
asyncio.run(main())
