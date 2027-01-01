# Drives the real app (Electron) against the stand-in X. Usage: ui.py <cdp port> <fake port> <shots dir>
import asyncio,sys,json,time,urllib.request,os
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
        ck('columns stay even',await E("(()=>{const h=[...document.querySelectorAll('.mcol')].map(c=>c.offsetHeight);return h.length>1&&(Math.max(...h)-Math.min(...h))/Math.max(...h)<.2})()"),await E("[...document.querySelectorAll('.mcol')].map(c=>c.offsetHeight)"))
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
        p0=ctl('state')['pages']; await ui.click(f'article[data-id="{id}"] [data-t=like]'); ck('like shows at once',await E(f"document.querySelector('article[data-id=\"{id}\"] [data-t=like]').getAttribute('aria-pressed')=='true'"))
        t0=time.time()
        while time.time()-t0<30 and not ctl('state')['likes']: await asyncio.sleep(.05)
        ck('like: pressed on the right tweet',ctl('state')['likes']==[id],'%.2fs'%(time.time()-t0)); ck('at most one page load for it',ctl('state')['pages']<=p0+1,ctl('state')['pages']-p0)
        ck('only that one was liked',ctl('state')['likes']==[id])
        # person
        await ui.click('#feed .h[data-from=bob] >> nth=0'); ck('profile opens with details',await until("LVT.cur.f.kind=='profile'&&LVT.cur.user&&document.querySelector('.pf')"),await E("LVT.cur.f.id")); await asyncio.sleep(1); await ui.screenshot(path=D+'/4-profile.png')
        ck('bio is text, not page code',await E("document.querySelector('.pf .ds b')===null"))
        await ui.click('.pf [data-u=follow]'); ck('follow confirmed by X',await until("LVT.cur.user.following===true",30))
        ck('profile: numbers, banner and posts',await until("LVT.cur.user.followers_count==2400&&LVT.cur.user.statuses_count==5400&&LVT.cur.items.length>=20&&!!document.querySelector('.bn2').style.backgroundImage"),await E("document.querySelector('.pf .st').innerText"))
        await ui.click('.lh [data-p=reposts]'); ck('their retweets',await until("LVT.cur.f.kind=='reposts'&&LVT.cur.items.length>=20&&document.querySelector('.pf')")); await ui.click('.lh [data-p=media]'); ck('their media',await until("LVT.cur.f.kind=='media'&&LVT.cur.items.length>=20&&document.querySelector('.pf')")); await ui.click('.lh [data-p=profile]'); await until("LVT.cur.f.kind=='profile'")
        await E("LVT.run(1e9)"); ck('Load all stops at the end',await until("LVT.cur.end&&lvf.innerText.includes(\"That's everything\")",60),await E("LVT.cur.items.length"))
        await ui.click('.lh [data-p=best]'); t0=time.time(); ck('best of all time: carries on past empty pages, to the real end',await until("LVT.cur.f.best&&LVT.cur.items.length==12&&LVT.cur.end&&document.querySelector('.pf')",60),['%.1fs'%(time.time()-t0)]+await E("[LVT.cur.f.id,LVT.cur.items.length,LVT.cur.end,document.querySelector('#sort').value]")); await asyncio.sleep(.6); await ui.screenshot(path=D+'/5-best.png')
        await ui.click('.pf [data-u=more]'); await ui.click('.mnu .dng'); ck('block asks first',await until("document.querySelector('#lvask[open]')"))
        n=len([h for h in ctl('state')['hits'] if 'blocks' in h['op']]); ck('nothing sent before yes',n==0); await ui.click('#lvask [data-y]'); ck('block',await until("LVT.cur.user.blocking===true",30))
        await ui.click('.pf [data-u=more]'); await ui.click('.mnu button >> nth=2'); ck('mute',await until("LVT.cur.user.muting===true",30))
        for _ in range(50):
            if any('mutes' in h['op'] for h in ctl('state')['hits']): break
            await asyncio.sleep(.1)
        await asyncio.sleep(.5)
        ctl('refuse/1'); await E("scrollTo(0,0)"); await ui.click('#feed [data-t=bookmark] >> nth=0'); ck("X's refusal is shown, mark taken back",await until("lvt.innerText.includes('refused')",30) and await E("!view[0].bookmarked"),await E("lvt.innerText")); ctl('refuse/0')
        ck('it is kept under Problems, with the tweet',await E("LVT.probs.length==1&&LVT.probs[0].tw.id==view[0].id&&!document.querySelector('[data-go=problems]').hidden")); await ui.click('[data-go=problems]'); await asyncio.sleep(.3); await ui.screenshot(path=D+'/p-problems.png'); await ui.click('[data-pr=again]'); ck('Try again works and clears it',await until("LVT.probs.length==0",30) and await E("view[0].bookmarked")); await ui.click('#pane [data-pc]')
        # second account
        await ui.keyboard.press('a'); ck('account 2 asks for its own sign in',await until("lvf.innerText.includes('Sign in to account 2')")); await signin()
        ck('account 2 in',await until("LVT.cur.n==2&&LVT.cur.items.length>=20&&LVT.S().accounts[1].user"),await E("LVT.S().accounts.map(a=>a.user&&a.user.screen_name)"))
        last=[h for h in ctl('state')['hits'] if h['op']=='HomeLatestTimeline'][-1]; ck('sign-ins stay apart',last['cookie']=='second',last['cookie'])
        await ui.keyboard.press('a'); ck('switch back is instant',await until("LVT.cur.n==1&&LVT.cur.items.length>100",3))
        # saving
        await E("scrollTo(0,0)"); id=await E("view.find(t=>t.media.length==1&&t.media[0].type=='video').id"); await E(f"while(!document.querySelector('article[data-id=\"{id}\"]'))more();document.querySelector('article[data-id=\"{id}\"]').scrollIntoView({{block:'center'}})")
        await ui.click(f'article[data-id="{id}"] [data-t=save]'); ck('save as',await until("svp.innerText.includes('Finished: 1 saved')"),id+'.mp4')
        import os; sv=os.environ.get('TB_TEST_SAVE'); ck("X's own file name",not sv or os.listdir(sv)==[id+'.mp4'],sv and os.listdir(sv))
        # viewer
        await E("scrollTo(0,0);document.querySelector('#feed a[data-mi]').scrollIntoView({block:'center'})"); await ui.click('#feed a[data-mi] >> nth=0'); ck('viewer opens',await until("VW.open")); await ui.keyboard.press('Escape')
        # search, thread, rate limit
        await ui.click('[data-go=search]'); await ui.fill('#s1','cats'); await ui.fill('#s2','@bob'); await ui.click('#sfd .pri'); ck('search',await until("LVT.cur.f.kind=='search'&&LVT.cur.items.length>=20"),await E("LVT.cur.f.id"))
        # replies window
        y0=await E("(scrollTo(0,700),scrollY)"); await asyncio.sleep(.3); y0=await E("scrollY"); n0=await E("LVT.cur.items.length"); await asyncio.sleep(3); p0=ctl('state')['pages'] # the helper pages have finished loading
        ids=await E("[...document.querySelectorAll('#feed article')].filter(a=>{const r=a.getBoundingClientRect();return r.top>150&&r.top<700}).map(a=>a.dataset.id)")
        t0=time.time(); await ui.click(f'article[data-id="{ids[0]}"] .hd',position={'x':300,'y':6}); ck('clicking a tweet opens it over the feed',await until("LVT.host=='pop'&&document.querySelector('#thf .foc')",2),'%.2fs'%(time.time()-t0))
        ck('replies arrive',await until("document.querySelectorAll('#thc .tg').length>=8"),'%.2fs'%(time.time()-t0)); ck('without loading X again',ctl('state')['pages']==p0)
        ck('the tweet it answers is above it',await E("document.querySelectorAll('#thp .tw').length==1&&document.querySelector('#thp .tw').classList.contains('ln')")); ck('replies to replies are joined',await E("document.querySelectorAll('#thc .tg')[0].querySelectorAll('.tw').length==2")); await asyncio.sleep(.4); await ui.screenshot(path=D+'/7-replies.png')
        for _ in range(12):
            await E("thb.scrollTop=thb.scrollHeight"); await asyncio.sleep(.35)
        ck('scrolling gets every reply',await until("document.querySelectorAll('#thc .tg').length==24&&LVT.th.end",10),await E("[document.querySelectorAll('#thc .tg').length,LVT.th.end,LVT.th.err]")); ck('similar tweets are separate, at the end',await E("document.querySelectorAll('#thm .tg').length==2&&thm.innerText.startsWith('More tweets like this')")); await ui.screenshot(path=D+'/8-similar.png')
        await ui.select_option('#ths','like'); ck('replies by likes',await E("(()=>{const l=[...document.querySelectorAll('#thc .tg')].map(g=>LVT.th.ids.get(g.querySelector('.tw').dataset.id).favorite_count);return l.length==24&&l.every((x,i)=>!i||l[i-1]>=x)})()")); await ui.select_option('#ths','')
        big=await E("[...document.querySelectorAll('#thb .tx')].map(e=>getComputedStyle(e).fontSize)"); ck('all text in the window is one size',len(set(big))==1,set(big))
        await E("document.querySelector('.smr').scrollIntoView({block:'center'})"); g0=await E("LVT.th.id"); await ui.click('.smr >> nth=0'); ck('more replies load in place',await until("document.querySelector('#thc .tg').querySelectorAll('.tw').length==4"),await E("document.querySelector('#thc .tg').querySelectorAll('.tw').length")); ck('  same tweet still open',await E("LVT.th.id")==g0)
        rid=await E("document.querySelectorAll('#thc .tw')[3].dataset.id"); await E("document.querySelectorAll('#thc .tw')[3].scrollIntoView({block:'center'})"); await ui.click(f'#thc article[data-id="{rid}"] [data-t=like]'); ck('like a reply',await E(f"LVT.th.ids.get('{rid}').favorited"))
        await ui.click(f'#thc article[data-id="{rid}"] .tx',position={'x':300,'y':6}); ck('a reply opens in the same window',await until(f"LVT.th.id=='{rid}'&&document.querySelectorAll('#thc .tg').length>=7"),await E("[LVT.th.id,LVT.host,LVT.th.busy,LVT.th.err,LVT.th.got,document.querySelectorAll('#thc .tg').length]")+[rid]); await ui.click('#thk'); ck('back to the first tweet',await until(f"LVT.th.id=='{ids[0]}'",2))
        for _ in range(60):
            if rid in ctl('state')['likes']: break
            await asyncio.sleep(.1)
        ck('that like reached X',rid in ctl('state')['likes'])
        await ui.keyboard.press('Escape'); ck('Esc closes it, feed is where it was',await E("[LVT.host=='',scrollY]")==[True,y0],[y0,await E("scrollY")])
        await asyncio.sleep(.3); await E("scrollTo(0,document.documentElement.scrollHeight)"); ck('feed still loads more after',await until(f"LVT.cur.items.length>{n0}"),[n0]+await E("(c=>[c.f.kind,c.items.length,c.end,c.busy,c.none,c.stuck,c.err,c.stale,!!c.pend,shown,view.length,scrollY,document.querySelector('#sort').value,lvf.innerText.slice(0,40)])(LVT.cur)"))
        t0=time.time(); await ui.click('[data-go=bookmarks]'); ck('another feed opens',await until("LVT.cur.f.kind=='bookmarks'&&LVT.cur.items.length>=20"),'%.2fs'%(time.time()-t0)); ck('without loading X again (the buttons page may start meanwhile)',ctl('state')['pages']<=p0+1,ctl('state')['pages']-p0)
        ctl('limit/1'); await ui.click('[data-go=likes]'); ck('slow-down message',await until("lvt.innerText.includes('slow down')",25),await E("lvt.innerText")); ctl('limit/0'); await ui.click('[data-go=bookmarks]'); ck('other pages are not held up by it',await until("LVT.cur.f.kind=='bookmarks'&&!LVT.cur.err&&!LVT.cur.busy",5))
        await ui.keyboard.press('m'); ck('side menu hides',await E("!document.body.classList.contains('rail')")); await ui.keyboard.press('m')
        # old features beside it
        await ui.click('[data-go=files]'); await asyncio.sleep(.5); ck('archive has its file button, live does not',await E("!document.querySelector('#lw').hidden&&!document.querySelector('#svb').hidden")); ck('no side panel button on the archive',await E("tmb.hidden")); ck('files: welcome',await E("!LV.on&&feed.innerText.includes('Open a Twitter/X export')"))
        import json; af=os.path.join(D,'arch.json'); json.dump([{'id':str(1000+i),'full_text':'Archived %d'%i,'created_at':'2025-03-04 10:00:00 +00:00','screen_name':'zed','name':'Zed','favorite_count':5,'favorited':True,'bookmarked':True,'url':'https://x.com/zed/status/%d'%(1000+i),'media':[{'type':'photo','thumbnail':'http://localhost:%s/media/%d.jpg'%(sys.argv[2],i),'original':'http://localhost:%s/media/%d.jpg'%(sys.argv[2],i)}]} for i in range(8)],open(af,'w'))
        await ui.set_input_files('#file',af); ck('archive file opens',await until("document.querySelectorAll('#feed article').length==8")); await ui.click('#feed a[data-mi] >> nth=0'); await until("VW.open"); ck('archive tweets have no like or bookmark button, in the list or viewer',await E("!document.querySelector('#feed [data-t=like],#feed [data-t=bookmark],#vcap [data-t=like],#vcap [data-t=bookmark]')")); await ui.keyboard.press('Escape')
        t=[{'id':str(i),'created_at':'2024-01-0%d 10:00:00 +00:00'%(i%9+1),'full_text':'old %d'%i,'media':[],'screen_name':'zed','name':'Zed','profile_image_url':'','favorite_count':i,'url':'https://x.com/zed/status/%d'%i,'retweeted_status':'9' if i%2 else None} for i in range(1,31)]
        await E("s=>readFile(new File([s],'bookmarks.json'))",json.dumps(t)); ck('export opens as before',await until("all.length==30&&!LV.on"))
        ck('export has old card, retweet filter works',await E("!!document.querySelector('#feed .mt')&&!document.querySelector('#feed .lv')")); await ui.keyboard.press('t'); ck('hide retweets in a file',await until("view.length==15",2),await E("[view.length,filt,JSON.stringify(XF),document.activeElement.id]"))
        await ui.click('[data-go=following]'); ck('back to live, own filters',await until("LV.on&&LVT.cur.items.length>100&&XF.rt=='show'")); await ui.click('[data-go=lists]'); await until("document.querySelectorAll('.lsc').length==2"); await ui.click('.lsc >> nth=0'); ck('that list still has its filters',await until("LVT.cur.f.kind=='list'&&XF.rt=='hide'&&filt=='media'&&document.querySelector('#sort').value=='like'")); await ui.screenshot(path=D+'/6-list.png'); await ui.click('#feed .h >> nth=0'); await until("document.querySelector('.pf')")
        for w,md in ((1100,'mas'),(1360,'list'),(1440,'mas'),(1920,'list'),(1920,'mas')):
            await E(f"document.querySelector('#views [data-m={md}]').click()")
            await ui.set_viewport_size({'width':w,'height':900}); await asyncio.sleep(.6)
            await asyncio.sleep(.2); m=await E("(()=>{scrollTo(0,0);const r=e=>e.getBoundingClientRect(),h=document.querySelector('header .bar'),c=[...document.querySelectorAll('#feed article')];return{side:document.documentElement.scrollWidth-innerWidth,rows:[...document.querySelectorAll('header .row')].filter(e=>e.offsetHeight).length,h:document.querySelector('header').offsetHeight,cut:[...document.querySelectorAll('header .row')].some(e=>e.scrollWidth>e.clientWidth+1),bar:r(document.querySelector('#r1')).left,ph:Math.round(r(document.querySelector('.pf')).left),pr:Math.round(r(document.querySelector('.pf')).right),tl:Math.min(...c.map(e=>Math.round(r(e).left))),tr:Math.max(...c.map(e=>Math.round(r(e).right)))}})()")
            ck(f'{w} wide: no sideways scroll, 2 rows, nothing cut',m['side']<=0 and m['rows']==2 and not m['cut'],m); ck('  profile card level with tweets',m['ph']==m['tl'] and m['pr']==m['tr']); await ui.screenshot(path=D+f'/w{w}{md}.png')
        # round 3
        await ui.set_viewport_size({'width':1600,'height':950}); await ui.click('[data-go=following]'); await until("LV.on&&LVT.cur.f.kind=='following'"); await E("document.querySelector('#views [data-m=mas]').click();scrollTo(0,0)"); await asyncio.sleep(.5)
        ck('archive-only buttons are gone in live',await E("['#lw','#svb','#year'].every(q=>document.querySelector(q).hidden)&&document.querySelector('#apb').hidden"))
        await E("while(shown<view.length)more()"); i8=await E("(view.find(t=>t.media.length==8)||{}).id"); ck('a tweet with 8 pictures shows 4, the last with +4',bool(i8) and await E(f"document.querySelectorAll('#feed article[data-id=\"{i8}\"] .med>*').length==4&&document.querySelector('#feed article[data-id=\"{i8}\"] .mplus').textContent=='+4'"),i8)
        await E(f"document.querySelector('#feed article[data-id=\"{i8}\"]').scrollIntoView({{block:'center'}})"); await ui.click(f'#feed article[data-id="{i8}"] .smo'); ck('  Show more shows all 8, here',await until(f"document.querySelectorAll('#feed article[data-id=\"{i8}\"] .med>*').length==8&&!document.querySelector('#feed article[data-id=\"{i8}\"] .smo')",2) and await E("LVT.host==''"))
        il=await E("view.find(t=>t.full_text.length>400&&t.media.length<=4).id"); await E(f"document.querySelector('#feed article[data-id=\"{il}\"]').scrollIntoView({{block:'center'}})")
        ck('a long tweet is cut like on X, with Show more',await E(f"(a=>a.querySelector('.tx').innerText.endsWith('…')&&a.querySelector('.tx').innerText.length<300&&!!a.querySelector('.smo'))(document.querySelector('#feed article[data-id=\"{il}\"]'))"),await E(f"document.querySelector('#feed article[data-id=\"{il}\"] .tx').innerText.length"))
        await ui.click(f'#feed article[data-id="{il}"] .smo'); ck('  Show more shows it all, without opening it',await until(f"document.querySelector('#feed article[data-id=\"{il}\"] .tx').innerText.length>400",2) and await E("LVT.host==''"),await E(f"[document.querySelector('#feed article[data-id=\"{il}\"] .tx').innerText.length,LVT.host,OPENX.has('{il}')]"))
        ij=await E("(view.find(t=>t.lang=='ja'&&t.full_text.length<100)||{}).id"); await E(f"document.querySelector('#feed article[data-id=\"{ij}\"]').scrollIntoView({{block:'center'}})")
        ck('another language shows in English, like on X',await until(f"(a=>a.querySelector('.tx').innerText.startsWith('EN:')&&a.querySelector('.trn').innerText.includes('Translated from Japanese'))(document.querySelector('#feed article[data-id=\"{ij}\"]'))",5),ij); await ui.screenshot(path=D+'/r-translated.png')
        await ui.click(f'#feed article[data-id="{ij}"] .trn button'); ck('  Show original',await until(f"document.querySelector('#feed article[data-id=\"{ij}\"] .tx').innerText.startsWith('これは')",2) and await E("LVT.host==''"),await E(f"[document.querySelector('#feed article[data-id=\"{ij}\"] .tx').innerText,LVT.host,TRO.has('{ij}')]"))
        await ui.click(f'#feed article[data-id="{ij}"] .trn button'); ck('  and back to English',await until(f"document.querySelector('#feed article[data-id=\"{ij}\"] .tx').innerText.startsWith('EN:')",2))
        il2=await E("view.find(t=>t.full_text.length>400&&t.id!=" + "'"+"'"+"+'"+"'"+").id") if False else il
        await E(f"LVT.openThread(view.find(t=>t.full_text.length>400&&t.id!='{il}').id)"); ck('the open tweet itself is never cut',await until("LVT.th.got&&!!document.querySelector('#thf .foc')&&!document.querySelector('#thf .foc .smo')&&document.querySelector('#thf .foc .tx').innerText.length>400",8)); await ui.keyboard.press('Escape'); await asyncio.sleep(1)
        await E(f"document.querySelector('#feed article[data-id=\"{i8}\"]').scrollIntoView({{block:'center'}})"); await asyncio.sleep(.6); await ui.screenshot(path=D+'/p-eight.png')
        P=lambda i:E(f"Math.round(document.querySelector('#feed article[data-id=\"{i}\"]').getBoundingClientRect().top)")
        y0=await P(i8); await ui.click(f'#feed article[data-id="{i8}"] a[data-mi="5"]'); ck('viewer opens the 6th',await until("VW.open&&VW.mi==5")); ck('viewer shows likes and buttons',await E("!!document.querySelector('#vcap .lv [data-t=like]')&&vcap.innerText.includes('6 of 8')")); await asyncio.sleep(.3); await ui.screenshot(path=D+'/p-viewer.png')
        l0=await E(f"!!view.find(t=>t.id=='{i8}').favorited"); await ui.click('#vcap [data-t=like]'); ck('like from the viewer',await E(f"!!view.find(t=>t.id=='{i8}').favorited")!=l0 and await E("getComputedStyle(document.querySelector('#vcap [data-t=like]')).color")=='rgb(249, 24, 128)')
        for _ in range(3): await ui.keyboard.press('ArrowRight'); await asyncio.sleep(.12)
        BK="dispatchEvent(new MouseEvent('mouseup',{button:3,bubbles:true,cancelable:true}))"
        await E(BK); await asyncio.sleep(.4); ck('mouse back from the viewer: exact same spot',await E("!VW.open") and await P(i8)==y0,[y0,await P(i8)])
        await ui.click(f'#feed article[data-id="{i8}"] .tx'); await until("LVT.host=='pop'&&LVT.th.got"); await asyncio.sleep(.4); await ui.click('#thf a[data-mi="2"]'); await until("VW.open"); await E(BK); await asyncio.sleep(.3); ck('back from a picture in the popup stays in the popup',await E("!VW.open&&LVT.host=='pop'")); await E(BK); await asyncio.sleep(.4); ck('back again: feed, exact same spot',await E("LVT.host==''") and await P(i8)==y0,[y0,await P(i8)])
        # side panel
        await ui.keyboard.press('p'); await ui.click(f'#feed article[data-id="{i8}"] .tx'); ck('side panel',await until("LVT.host=='side'")); await asyncio.sleep(.8)
        g="(()=>{const r=e=>e.getBoundingClientRect(),c=[...document.querySelectorAll('#feed article')].map(r).filter(x=>x.width),p=r(thx);return{fl:Math.round(Math.min(...c.map(x=>x.left))),fr:Math.round(Math.max(...c.map(x=>x.right))),pl:Math.round(p.left),pr:Math.round(p.right),w:document.documentElement.clientWidth,over:document.documentElement.scrollWidth-innerWidth}})()"
        m=await E(g); ck('masonry: feed and panel side by side',m['fr']<m['pl'] and m['pr']<=m['w'] and m['over']<=0,m); await ui.screenshot(path=D+'/p-side.png')
        await E("document.querySelector('#views [data-m=list]').click()"); await asyncio.sleep(.6); m=await E(g); a=m['fl']-64; z=m['w']-m['pr']; ck('list: two columns centred together',m['fr']<m['pl'] and abs(a-z)<=3,[m,a,z]); await ui.screenshot(path=D+'/p-side-list.png')
        other=await E("[...document.querySelectorAll('#feed article')].map(a=>a.dataset.id).find(x=>x!=LVT.th.id)"); await E(f"LVT.openThread('{other}')"); ck('another tweet replaces it',await until(f"LVT.th.id=='{other}'&&LVT.th.got")); await ui.keyboard.press('Escape'); ck('Esc closes the panel',await E("LVT.host==''")); await ui.keyboard.press('p')
        # tabs
        n=await E("LVT.tabs.length"); tid=await E("(()=>{const a=[...document.querySelectorAll('#feed article')].find(a=>{const b=a.getBoundingClientRect();return b.top>150&&b.top<800});return a.dataset.id})()"); y0=await P(tid); await ui.click(f'#feed article[data-id="{tid}"] .tx',button='middle'); ck('middle click: new tab behind',await until(f"LVT.tabs.length=={n+1}&&LVT.at==0"),await E("LVT.tabs.length"))
        await ui.click(f'#feed article[data-id="{tid}"] .tx',button='right'); ck('right click menu offers a new tab',await E("document.querySelector('.mnu').innerText.includes('Open in a new tab')")); await ui.keyboard.press('Escape'); await E("document.querySelectorAll('.mnu').forEach(m=>m.remove())")
        await asyncio.sleep(1.5); await ui.click('.tab >> nth=1'); ck('the tab shows the tweet, already loaded',await until(f"LVT.host=='page'&&LVT.th.id=='{tid}'&&document.querySelectorAll('#thc .tg').length>=7",3)); await asyncio.sleep(.3); await ui.screenshot(path=D+'/p-tab.png')
        await ui.click('.tab >> nth=0'); await asyncio.sleep(.3); ck('first tab is as it was',await P(tid)==y0 and await E("LVT.host==''"),[y0,await P(tid)]); await ui.keyboard.press('Control+Tab'); ck('Ctrl+Tab',await E("LVT.at==1")); await ui.click('#thf .h'); ck('a name in a tab opens in that tab',await until("LVT.at==1&&LVT.host==''&&LVT.cur.f.kind=='profile'&&LVT.cur.items.length>0")); await ui.keyboard.press('Alt+ArrowLeft'); ck('back to the tweet',await until(f"LVT.host=='page'&&LVT.th.id=='{tid}'",3)); await ui.keyboard.press('Control+w'); ck('Ctrl+W closes it',await E(f"LVT.tabs.length=={n}&&LVT.host==''&&LVT.cur.f.kind=='following'"))
        # explore, short profile, gif, downloads, settings
        await ui.click('[data-go=explore]'); ck('Explore',await until("document.querySelectorAll('.trc').length==3&&LVT.cur.items.length==2"),await E("lvh.innerText.slice(0,80)")); await asyncio.sleep(.3); await ui.screenshot(path=D+'/p-explore.png'); await ui.click('.trc >> nth=0'); ck('a trend opens its tweets',await until("LVT.cur.f.kind=='search'&&LVT.cur.f.id=='Big match'&&LVT.cur.items.length>0"))
        t0=time.time(); await E("LVT.open({kind:'profile',id:'dan'})"); ck('no loading bar left over from the page before',await until("LVT.cur.items.length==20&&!document.querySelector('#lvf .pb')",3)); await E("scrollTo(0,document.documentElement.scrollHeight)"); ck('a short profile: knows it is finished',await until("LVT.cur.end&&!document.querySelector('#lvf .pb')",8),['%.1fs'%(time.time()-t0)]+await E("(c=>[c.f.kind,c.f.id,c.items.length,c.end,c.busy,c.none,c.stuck,c.err,c.stale,c.resumed,shown,view.length,document.querySelector('#sort').value,lvf.innerText.slice(0,40)])(LVT.cur)"))
        await ui.click('[data-go=following]'); await until("LVT.cur.f.kind=='following'"); gid=await E("(view.find(t=>t.media.length==1&&t.media[0].type=='animated_gif')||{}).id"); await E(f"while(!document.querySelector('#feed article[data-id=\"{gid}\"]'))more();document.querySelector('#feed article[data-id=\"{gid}\"]').scrollIntoView({{block:'center'}})"); await asyncio.sleep(.5); await ui.click(f'#feed article[data-id="{gid}"] [data-t=save]'); ck('GIF saved',await until(f"svp.innerText.includes('Finished')&&svp.innerText.includes('1 saved')",40),await E("svp.innerText"))
        if sv:
            for _ in range(200):
                if os.path.exists(os.path.join(sv,gid+'.gif')): break
                await asyncio.sleep(.2)
            gb=open(os.path.join(sv,gid+'.gif'),'rb').read(); import struct; ck('  a real .gif, 24 frames, right size',gb[:6]==b'GIF89a' and struct.unpack('<HH',gb[6:10])==(160,120) and gb.count(b'\x21\xf9\x04')==24,[len(gb),gb.count(b'\x21\xf9\x04')])
        await ui.click('[data-go=downloads]'); ck('Downloads lists them, newest first',await until("document.querySelectorAll('#dll .prw').length>=2") and await E(f"document.querySelector('#dll .prw b').innerText=='{gid}.gif'")); await ui.screenshot(path=D+'/p-downloads.png'); await ui.click('[data-go=settings]'); ck('Settings',await E("pane.innerText.includes('Open tweets in')")); await ui.screenshot(path=D+'/p-settings.png'); await ui.keyboard.press('Escape'); ck('closes',await E("pane.hidden"))
        ck('top strip matches the theme',await E("getComputedStyle(tstrip).backgroundColor==getComputedStyle(document.body).backgroundColor"))
        # round 4 (2.3.0)
        await ui.set_viewport_size({'width':1600,'height':950}); await E("document.querySelectorAll('dialog[open]').forEach(d=>d.close())"); await ui.click('[data-go=following]'); await until("LV.on&&LVT.cur.f.kind=='following'&&LVT.cur.items.length>20"); await E("document.querySelector('#views [data-m=list]').click();scrollTo(0,0)"); await asyncio.sleep(.5)
        ck('list is 20% wider, text the same size',await E("Math.round(document.querySelector('#feed article').getBoundingClientRect().width)")==744 and await E("getComputedStyle(document.documentElement).getPropertyValue('--tz').trim()")=='1',await E("[document.querySelector('#feed article').getBoundingClientRect().width,getComputedStyle(document.documentElement).getPropertyValue('--tz')]"))
        if await E("LVT.host"): await ui.keyboard.press('Escape')
        if await E("LVT.S&&localStorage.bmlive&&JSON.parse(localStorage.bmlive).tm")=='side': await ui.keyboard.press('p')
        fid=await E("view.find(t=>!t.media.length).id"); await E(f"LVT.openThread('{fid}')"); await until("LVT.host=='pop'&&document.querySelectorAll('#thc a[data-mi]').length>1",10)
        await ui.click('#thc a[data-mi] >> nth=0'); ck('a picture in a popup opens the viewer',await until("VW.open",3))
        ck('  the viewer goes through the popup\'s pictures only',await E("VW.src.every(t=>document.querySelector('#thx article[data-id=\"'+t.id+'\"]'))&&VW.src.length>1"),await E("VW.src.length"))
        for _ in range(60): await ui.keyboard.press('ArrowRight')
        ck('  at the end it stops, no going round',await E("VW.ti==VW.src.map(t=>vMedia(t).length>0).lastIndexOf(true)&&document.querySelector('#vbn').disabled"),await E("[VW.ti,VW.src.length]"))
        ck('viewer: one bar along the top',await E("(r=>r.top<=1&&r.width>=innerWidth-2&&r.height>=30)(vtop.getBoundingClientRect())&&['#vbp','#vbn','#vss','#vx'].every(q=>vtop.contains(document.querySelector(q)))"))
        await ui.keyboard.press('h'); ck('  H hides it',await E("getComputedStyle(vtop).display=='none'")); await ui.keyboard.press('h'); await asyncio.sleep(.2); await ui.screenshot(path=D+'/q-viewer-bar.png')
        await ui.keyboard.press('Escape'); ck('  closing it leaves the popup open',await until("!VW.open&&LVT.host=='pop'",3),await E("[VW.open,LVT.host,document.activeElement&&document.activeElement.id]"))
        y0=await E("thb.scrollTop"); s0=await E("scrollY"); await ui.mouse.move(200,500); await ui.mouse.wheel(0,700); await asyncio.sleep(.4)
        ck('the wheel beside the popup scrolls the popup, not the feed',await E("thb.scrollTop")>y0+300 and await E("scrollY")==s0,[y0,await E("thb.scrollTop"),s0,await E("scrollY")])
        await ui.keyboard.press('Escape')
        # videos pause when another tweet opens, or when they leave the screen
        vid=await E("(view.find(t=>t.media.length==1&&t.media[0].type=='video')||{}).id"); await E(f"while(!document.querySelector('#feed article[data-id=\"{vid}\"]'))more();document.querySelector('#feed article[data-id=\"{vid}\"]').scrollIntoView({{block:'center'}})"); await asyncio.sleep(.6)
        await ui.click(f'#feed article[data-id="{vid}"] .mw'); ck('a video plays in the feed',await until(f"!document.querySelector('#feed article[data-id=\"{vid}\"] video').paused",5))
        await E(f"LVT.openThread('{fid}')"); ck('  opening another tweet pauses it',await until(f"document.querySelector('#feed article[data-id=\"{vid}\"] video').paused",3)); await ui.keyboard.press('Escape'); await asyncio.sleep(.3)
        await ui.click(f'#feed article[data-id="{vid}"] .mw'); await until(f"!document.querySelector('#feed article[data-id=\"{vid}\"] video').paused",5); await E("scrollBy(0,3000)"); ck('  scrolling it out of sight pauses it',await until(f"document.querySelector('#feed article[data-id=\"{vid}\"] video').paused",3))
        # grid: dragging on a playing video doesn't pause it
        await E("document.querySelector('#views [data-m=grid]').click()"); await asyncio.sleep(.6); await E(f"while(!document.querySelector('#feed article[data-id=\"{vid}\"]'))more();document.querySelector('#feed article[data-id=\"{vid}\"]').scrollIntoView({{block:'center'}})"); await asyncio.sleep(.5)
        await ui.click(f'#feed article[data-id="{vid}"] .mw'); await until(f"!document.querySelector('#feed article[data-id=\"{vid}\"] video').paused",5); r=await E(f"(b=>({{x:b.left,y:b.bottom,w:b.width,h:b.height}}))(document.querySelector('#feed article[data-id=\"{vid}\"] video').getBoundingClientRect())")
        await ui.mouse.move(r['x']+20,r['y']-r['h']*.6); await ui.mouse.down(); await ui.mouse.move(r['x']+r['w']*.7,r['y']-r['h']*.6,steps=6); await ui.mouse.up(); await asyncio.sleep(.3)
        ck('grid: dragging across a playing video keeps it playing',await E(f"!document.querySelector('#feed article[data-id=\"{vid}\"] video').paused"))
        # margins
        w0=await E("feed.getBoundingClientRect().width"); await E("mgr.value=20;mgr.dispatchEvent(new Event('input'))"); await asyncio.sleep(.5); w1=await E("feed.getBoundingClientRect().width")
        al=await E("(f=>{const h=document.querySelector('#r1').getBoundingClientRect();return[Math.round(f.left-h.left),Math.round(h.right-f.right)]})(feed.getBoundingClientRect())")
        ck('grid margins: narrower, header level with it',w1<w0*.7 and abs(al[0])<=14 and abs(al[1])<=14,[w0,w1,al]); await ui.screenshot(path=D+'/q-margins.png'); await E("mgr.value=0;mgr.dispatchEvent(new Event('input'))")
        # media wall
        await E("document.querySelector('#views [data-m=media]').click();scrollTo(0,0)"); await asyncio.sleep(.8)
        ck('media wall: every picture and video on its own',await E("feed.classList.contains('wall')&&document.querySelectorAll('#feed .wt').length==view.slice(0,shown).reduce((n,t)=>n+t.media.length,0)&&document.querySelectorAll('#feed .wt').length>10"),await E("[document.querySelectorAll('#feed .wt').length,view.slice(0,shown).reduce((n,t)=>n+t.media.length,0)]"))
        await ui.screenshot(path=D+'/q-wall.png'); tm=await E("(a=>[a.dataset.id,+a.dataset.wm])([...document.querySelectorAll('#feed .wt')].find(a=>+a.dataset.wm==3))")
        await ui.click(f'#feed .wt[data-id="{tm[0]}"][data-wm="3"] a'); ck('  a click opens that one in the viewer',await until(f"VW.open&&VW.src[VW.ti].id=='{tm[0]}'&&VW.mi==3",3))
        # replies beside the viewer
        await ui.keyboard.press('r'); ck('viewer: R shows the tweet and replies on the right',await until(f"LVT.host=='vside'&&vw.contains(thx)&&LVT.th.id=='{tm[0]}'&&LVT.th.got",8))
        await asyncio.sleep(.4); await ui.screenshot(path=D+'/q-viewer-replies.png'); n0=await E("VW.ti")
        for _ in range(9): await ui.keyboard.press('ArrowRight')
        ck('  it follows the viewer to the next tweet',await until("VW.src[VW.ti].id==LVT.th.id&&LVT.host=='vside'",5),await E("[VW.ti,VW.src[VW.ti].id,LVT.th.id]"))
        await ui.keyboard.press('Escape'); ck('  closing the viewer puts it away',await until("!VW.open&&LVT.host==''&&!vw.contains(thx)",3),await E("[VW.open,LVT.host,vw.contains(thx),document.activeElement&&document.activeElement.id]"))
        await E("document.querySelector('#views [data-m=list]').click();scrollTo(0,0)"); await asyncio.sleep(.5)
        # right-click, then a letter
        sv=os.environ.get('TB_TEST_SAVE'); before=len(os.listdir(sv)) if sv else 0; pid=await E("view.find(t=>t.media.length==1&&t.media[0].type=='photo').id"); await E(f"while(!document.querySelector('#feed article[data-id=\"{pid}\"]'))more();document.querySelector('#feed article[data-id=\"{pid}\"]').scrollIntoView({{block:'center'}})"); await asyncio.sleep(.4)
        await ui.click(f'#feed article[data-id="{pid}"] a[data-mi]',button='right'); ck('right-click menu shows letters',await E("[...document.querySelectorAll('.mnu kbd')].map(k=>k.textContent).join('').startsWith('V')"),await E("document.querySelector('.mnu').innerText"))
        await ui.keyboard.press('v'); ck('  V saves that picture',await until("svp.innerText.includes('Finished: 1 saved')",10) and (not sv or len(os.listdir(sv))==before+1),await E("svp.innerText"))
        # side panel: the same tweet again closes it
        await ui.keyboard.press('p'); await ui.click(f'#feed article[data-id="{pid}"] .tx'); await until("LVT.host=='side'",3); await asyncio.sleep(.4); await ui.click(f'#feed article[data-id="{pid}"] .tx'); ck('side panel: clicking the same tweet closes it',await until("LVT.host==''",3)); await ui.keyboard.press('p')
        # profile: X's own Media tab, pictures then videos
        await E("LVT.open({kind:'profile',id:'bob'})"); await until("LVT.cur.items.length>0"); await ui.click('.lh [data-p=media]')
        ck('Media: X\'s own Photos tab',await until("LVT.cur.f.kind=='media'&&LVT.cur.f.sub=='photo'&&LVT.cur.items.length>=20",10) and any(h['op']=='UserMedia' and h['v'].get('filter')=='photo' for h in ctl('state')['hits']),await E("[LVT.cur.f.sub,LVT.cur.items.length]"))
        await E("scrollTo(0,document.documentElement.scrollHeight)"); ck('  and loads more as you scroll, to the end',await until("LVT.cur.items.length==60&&LVT.cur.end",20),await E("[LVT.cur.items.length,LVT.cur.end]")); await ui.screenshot(path=D+'/q-media.png')
        await ui.click('.lh [data-ms=video]'); ck('  Videos tab',await until("LVT.cur.f.sub=='video'&&LVT.cur.items.length>=20",10) and any(h['op']=='UserMedia' and h['v'].get('filter')=='video' for h in ctl('state')['hits']),await E("[LVT.cur.f.sub,LVT.cur.items.length]"))
        # add to a list, here
        await ui.click('.pf [data-u=more]'); await ui.keyboard.press('l'); ck('lists window: your lists, ticked where @bob is',await until("document.querySelectorAll('#lld .llr').length==2",15) and await E("[...document.querySelectorAll('#lld .llr input')].map(i=>i.checked).join()")=='true,false',await E("document.querySelector('#lld')&&document.querySelector('#lld').innerText"))
        await ui.screenshot(path=D+'/q-lists.png'); await ui.click('#lld .llr >> nth=0'); await ui.click('#lld .llr >> nth=1'); await ui.click('#lld [data-s]')
        ck('  Save changes both on X',await until("!document.querySelector('#lld')",15) and {(h['op'],h['v'].get('listId')) for h in ctl('state')['hits'] if h['op'].startswith('List') and 'Member' in h['op']}=={('ListRemoveMember','77'),('ListAddMember','78')},[(h['op'],h['v']) for h in ctl('state')['hits'] if 'Member' in h['op']])
        # explore list: one long card each
        await ui.click('[data-go=explore]'); await until("document.querySelectorAll('.trc').length==3"); ck('explore list: one card per row',await E("(l=>l.every(r=>Math.abs(r.left-l[0].left)<1&&Math.abs(r.width-l[0].width)<1)&&l[1].top>l[0].bottom-1)([...document.querySelectorAll('.trc')].map(e=>e.getBoundingClientRect()))"))
        # F3
        await ui.keyboard.press('F3'); ck('F3 shows X\'s hidden page as the app sees it',await until("!peek.hidden&&(pkimg.getAttribute('src')||'').startsWith('data:image/jpeg')&&pki.innerText.includes('answer')",8),await E("pki.innerText")); await asyncio.sleep(.6); await ui.screenshot(path=D+'/q-peek.png')
        await ui.click('#pks [data-pk=thread]'); ck('  and the replies page',await until("pki.innerText.includes('/status/')",6),await E("pki.innerText")); await ui.keyboard.press('F3'); ck('  F3 again closes it',await E("peek.hidden"))
        # X's page inside the app: the mouse's back button returns to the app from its first page
        old=list(pgs()); await E("xlive.show(1,'/bob','page')"); await until("LVT.S().showing",5)
        vp=None
        for _ in range(40):
            vp=next((x for x in pgs() if x not in old and x.url.endswith('/bob')),None)
            if vp and await vp.evaluate("window.__tbb||0"): break
            await asyncio.sleep(.25)
        ck('X page shown',vp is not None,[x.url for x in pgs()])
        if vp:
            cs=await vp.context.new_cdp_session(vp)
            try:
                for t in ['mousePressed','mouseReleased']: await cs.send('Input.dispatchMouseEvent',{'type':t,'x':300,'y':300,'button':'back','buttons':0,'clickCount':1})
            except Exception: pass
            ck('  mouse back on its first page: back to the app',await until("!LVT.S().showing",4))
        # next start: last time's tweets show straight away, then the newest replace them
        await ui.click('[data-go=following]'); await until("LVT.cur.f.kind=='following'"); await asyncio.sleep(2); t0=time.time(); await ui.reload(); ck("starts on last time's tweets",await until("document.querySelectorAll('#feed article').length>5",5),'%.2fs'%(time.time()-t0)); ck('then gets the newest',await until("LVT.cur.items.length>=20&&!LVT.cur.stale&&!LVT.cur.busy"),await E("[LVT.cur.items.length,LVT.cur.err]"))
        ck('no page errors',not errs,errs)
        print('FAILED' if bad else 'ALL OK',bad)
asyncio.run(main())
sys.exit(1 if bad else 0)
