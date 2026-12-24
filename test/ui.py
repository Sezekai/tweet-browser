# Drives the real app (Electron) against the stand-in X. Usage: ui.py <cdp port> <fake port> <shots dir>
import asyncio,sys,json,urllib.request
from playwright.async_api import async_playwright
C,F,D=sys.argv[1:4]
bad=0
def ck(n,ok,x=''):
    global bad
    if not ok: bad+=1
    print(('ok  ' if ok else 'BAD ')+n,x)
def ctl(p): return json.loads(urllib.request.urlopen(f'http://127.0.0.1:{int(F)+1}/{p}').read())
async def main():
    async with async_playwright() as p:
        b=await p.chromium.connect_over_cdp(f'http://127.0.0.1:{C}')
        def pgs(): return [x for c in b.contexts for x in c.pages]
        for _ in range(40):
            ui=next((x for x in pgs() if 'index.html' in x.url),None)
            if ui: break
            await asyncio.sleep(.3)
        errs=[]; ui.on('pageerror',lambda e:errs.append(str(e)))
        E=ui.evaluate; await ui.set_viewport_size({'width':1360,'height':900})
        async def until(js,s=15):
            for _ in range(int(s*5)):
                try:
                    if await E(js): return True
                except Exception: pass
                await asyncio.sleep(.2)
            return False
        ck('starts at sign in',await until("document.querySelector('#lvf').innerText.includes('Sign in')"),await E("lvf.innerText.slice(0,60)"))
        await ui.screenshot(path=D+'/1-signin.png')
        async def signin():
            await ui.click('#lvf [data-f=signin]')
            for _ in range(50):
                x=next((q for q in pgs() if '/i/flow/login' in q.url),None)
                if x: break
                await asyncio.sleep(.2)
            ck("X's page shows for sign in",await until("!xbar.hidden"))
            await x.click('#go'); await asyncio.sleep(.5)
        await signin()
        ck('signed in, Following opens by itself',await until("LVT.cur&&LVT.cur.f.kind=='following'&&LVT.cur.items.length>=20"),await E("[LVT.S().accounts[0].user,LVT.cur.items.length]"))
        ck('X page hidden again',await E("xbar.hidden"))
        ck('right tab used',await E("+LVT.cur.items[0].id>=200000&&+LVT.cur.items[0].id<300000"))
        await until("document.querySelectorAll('#feed article').length>10")
        await ui.click('#views [data-m=mas]'); await asyncio.sleep(1.5); await ui.screenshot(path=D+'/2-following.png')
        n0=await E("LVT.cur.items.length")
        await E("scrollTo(0,document.documentElement.scrollHeight)")
        ck('scrolling loads more',await until(f"LVT.cur.items.length>{n0}"),await E("LVT.cur.items.length"))
        ck('no doubles',await E("new Set(LVT.cur.items.map(t=>t.id)).size==LVT.cur.items.length"))
        await E("scrollTo(0,0)")
        rt=await E("view.filter(t=>t.retweeted_status).length"); await ui.keyboard.press('t'); await asyncio.sleep(.3)
        ck('retweets hidden',rt>0 and await E("view.length>0&&view.every(t=>!t.retweeted_status)"),rt)
        await ui.click('#chips [data-f=media]'); await asyncio.sleep(.3)
        ck('media only + no retweets together',await E("view.length>0&&view.every(t=>t.media.length&&!t.retweeted_status)"))
        await ui.select_option('#sort','like'); await asyncio.sleep(.3)
        ck('most liked first',await E("view.every((t,i)=>!i||view[i-1].favorite_count>=t.favorite_count)"))
        await E("LVT.run(100)"); ck('Load 100 more, sorted, filters kept',await until("LVT.cur.note",60),await E("[LVT.cur.items.length,LVT.cur.note]"))
        ck('still in order after loading',await E("view.every((t,i)=>!i||view[i-1].favorite_count>=t.favorite_count)&&view.every(t=>t.media.length)"))
        ck('page shows same order in list',await E("(()=>{mode='list';relayout(true);return [...document.querySelectorAll('#feed article')].slice(0,20).every((a,i)=>a.dataset.id==view[i].id)})()"))
        for s in ['view','rt','rep','new']:
            await ui.select_option('#sort',s); ck('sort '+s,await E("view.length>5"))
        await ui.click('[data-go=lists]'); ck('lists',await until("document.querySelectorAll('.lsc').length==2")); await ui.screenshot(path=D+'/3-lists.png')
        await ui.click('.lsc >> nth=0'); ck('a list opens with its own order and filters',await until("LVT.cur.f.kind=='list'&&LVT.cur.items.length>=19&&view.length==all.length"),await E("ttl.textContent"))
        await ui.keyboard.press('t'); await ui.click('#chips [data-f=media]'); await ui.select_option('#sort','like')
        ck('list: media, no retweets, most liked',await E("view.length>0&&view.every((t,i)=>t.media.length&&!t.retweeted_status&&(!i||view[i-1].favorite_count>=t.favorite_count))"))
        await ui.keyboard.press('Alt+ArrowLeft'); ck('back',await until("LVT.cur.f.kind=='lists'"))
        await ui.click('[data-go=following]'); await until("LVT.cur.f.kind=='following'")
        ck('going back keeps what was loaded',await E("LVT.cur.items.length>100"))
        await E("scrollTo(0,0)"); await ui.click('#clr') ; await ui.select_option('#sort','exp')
        c0=await E("LVT.cur.items.length"); await E("shown=view.length;LVT.run(20)")
        ck('carries on after X page moved',await until(f"LVT.cur.items.length>{c0}",40),await E("[LVT.cur.items.length,LVT.cur.err]"))
        await E("scrollTo(0,0)"); await asyncio.sleep(.5)
        # like
        id=await E("view.find(t=>!t.favorited).id"); await E(f"document.querySelector('article[data-id=\"{id}\"]').scrollIntoView({{block:'center'}})")
        await ui.click(f'article[data-id="{id}"] [data-t=like]'); ck('like: pressed on the right tweet',await until(f"view.find(t=>t.id=='{id}').favorited",30),ctl('state')['likes'])
        ck('only that one was liked',ctl('state')['likes']==[id])
        # person
        await ui.click('#feed .h[data-from=bob] >> nth=0'); ck('profile opens with details',await until("LVT.cur.f.kind=='profile'&&LVT.cur.user&&document.querySelector('.pf')"),await E("LVT.cur.f.id")); await asyncio.sleep(1); await ui.screenshot(path=D+'/4-profile.png')
        ck('bio is text, not page code',await E("document.querySelector('.pf .ds b')===null"))
        await ui.click('.pf [data-u=follow]'); ck('follow confirmed by X',await until("LVT.cur.user.following===true",30))
        await E("LVT.run(1e9)"); ck('Load all stops at the end',await until("LVT.cur.end&&lvf.innerText.includes('everything')",60),await E("LVT.cur.items.length"))
        await ui.click('.lh [data-p=best]'); ck('best of all time',await until("LVT.cur.f.best&&LVT.cur.items.length>=20&&document.querySelector('.pf')"),await E("[LVT.cur.f.id,document.querySelector('#sort').value]")); await asyncio.sleep(.6); await ui.screenshot(path=D+'/5-best.png')
        await ui.click('.pf [data-u=more]'); await ui.click('.mnu .dng'); ck('block asks first',await until("document.querySelector('#lvask[open]')"))
        n=len([h for h in ctl('state')['hits'] if 'blocks' in h['op']]); ck('nothing sent before yes',n==0); await ui.click('#lvask [data-y]'); ck('block',await until("LVT.cur.user.blocking===true",30))
        await ui.click('.pf [data-u=more]'); await ui.click('.mnu button >> nth=2'); ck('mute',await until("LVT.cur.user.muting===true",30))
        ctl('refuse/1'); await E("scrollTo(0,0)"); await ui.click('#feed [data-t=bookmark] >> nth=0'); ck("X's refusal is shown, nothing marked",await until("lvt.innerText.includes('refused')",30) and await E("!view[0].bookmarked"),await E("lvt.innerText")); ctl('refuse/0')
        # second account
        await ui.keyboard.press('a'); ck('account 2 asks for its own sign in',await until("lvf.innerText.includes('Sign in to account 2')")); await signin()
        ck('account 2 in',await until("LVT.cur.n==2&&LVT.cur.items.length>=20&&LVT.S().accounts[1].user"),await E("LVT.S().accounts.map(a=>a.user&&a.user.screen_name)"))
        last=[h for h in ctl('state')['hits'] if h['op']=='HomeLatestTimeline'][-1]; ck('sign-ins stay apart',last['cookie']=='second',last['cookie'])
        await ui.keyboard.press('a'); ck('switch back is instant',await until("LVT.cur.n==1&&LVT.cur.items.length>100",3))
        # saving
        await E("scrollTo(0,0)"); id=await E("view.find(t=>t.media.length==1&&t.media[0].type=='video').id"); await E(f"while(!document.querySelector('article[data-id=\"{id}\"]'))more();document.querySelector('article[data-id=\"{id}\"]').scrollIntoView({{block:'center'}})")
        await ui.click(f'article[data-id="{id}"] [data-t=save]'); ck('save as',await until("svp.innerText.includes('Finished: 1 saved')"),await E("svp.innerText")); s=ctl('state'); 
        # viewer
        await E("scrollTo(0,0);document.querySelector('#feed a[data-mi]').scrollIntoView({block:'center'})"); await ui.click('#feed a[data-mi] >> nth=0'); ck('viewer opens',await until("VW.open")); await ui.keyboard.press('Escape')
        # search, thread, rate limit
        await ui.click('[data-go=search]'); await ui.fill('#s1','cats'); await ui.fill('#s2','@bob'); await ui.click('#sfd .pri'); ck('search',await until("LVT.cur.f.kind=='search'&&LVT.cur.items.length>=20"),await E("LVT.cur.f.id"))
        await ui.click('#feed [data-t=thread] >> nth=0'); ck('replies',await until("LVT.cur.f.kind=='thread'&&LVT.cur.items.length>=19"))
        ctl('limit/1'); await ui.click('[data-go=foryou]'); ck('slow-down message',await until("lvt.innerText.includes('slow down')",25),await E("lvt.innerText")); ctl('limit/0')
        await ui.keyboard.press('m'); ck('side menu hides',await E("!document.body.classList.contains('rail')")); await ui.keyboard.press('m')
        # old features beside it
        await ui.click('[data-go=files]'); await asyncio.sleep(.5); ck('files: welcome',await E("!LV.on&&feed.innerText.includes('Open a Twitter/X export')"))
        t=[{'id':str(i),'created_at':'2024-01-0%d 10:00:00 +00:00'%(i%9+1),'full_text':'old %d'%i,'media':[],'screen_name':'zed','name':'Zed','profile_image_url':'','favorite_count':i,'url':'https://x.com/zed/status/%d'%i,'retweeted_status':'9' if i%2 else None} for i in range(1,31)]
        await E("s=>readFile(new File([s],'bookmarks.json'))",json.dumps(t)); ck('export opens as before',await until("all.length==30&&!LV.on"))
        ck('export has old card, retweet filter works',await E("!!document.querySelector('#feed .mt')&&!document.querySelector('.lv')")); await ui.keyboard.press('t'); ck('hide retweets in a file',await until("view.length==15",2),await E("[view.length,filt,JSON.stringify(XF),document.activeElement.id]"))
        await ui.click('[data-go=following]'); ck('back to live, own filters',await until("LV.on&&LVT.cur.items.length>100&&XF.rt=='show'")); await ui.click('[data-go=lists]'); await until("document.querySelectorAll('.lsc').length==2"); await ui.click('.lsc >> nth=0'); ck('that list still has its filters',await until("LVT.cur.f.kind=='list'&&XF.rt=='hide'&&filt=='media'&&document.querySelector('#sort').value=='like'")); await ui.screenshot(path=D+'/6-list.png'); await ui.click('#feed .h >> nth=0'); await until("document.querySelector('.pf')")
        for w,md in ((1100,'mas'),(1360,'list'),(1440,'mas'),(1920,'list'),(1920,'mas')):
            await E(f"document.querySelector('#views [data-m={md}]').click()")
            await ui.set_viewport_size({'width':w,'height':900}); await asyncio.sleep(.6)
            m=await E("(()=>{scrollTo(0,0);const r=e=>e.getBoundingClientRect(),h=document.querySelector('header .bar'),c=[...document.querySelectorAll('#feed article')];return{side:document.documentElement.scrollWidth-innerWidth,rows:[...document.querySelectorAll('header .row')].filter(e=>e.offsetHeight).length,h:document.querySelector('header').offsetHeight,cut:[...document.querySelectorAll('header .row')].some(e=>e.scrollWidth>e.clientWidth+1),bar:r(document.querySelector('#r1')).left,ph:Math.round(r(document.querySelector('.pf')).left),pr:Math.round(r(document.querySelector('.pf')).right),tl:Math.min(...c.map(e=>Math.round(r(e).left))),tr:Math.max(...c.map(e=>Math.round(r(e).right)))}})()")
            ck(f'{w} wide: no sideways scroll, 2 rows, nothing cut',m['side']<=0 and m['rows']==2 and not m['cut'],m); ck('  profile card level with tweets',m['ph']==m['tl'] and m['pr']==m['tr']); await ui.screenshot(path=D+f'/w{w}{md}.png')
        ck('no page errors',not errs,errs)
        print('FAILED' if bad else 'ALL OK',bad)
asyncio.run(main())
sys.exit(1 if bad else 0)
