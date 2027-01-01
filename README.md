# Tweet Browser

A Windows app for browsing X (Twitter): live feeds, lists and profiles you can sort and filter, beside your own exports and archives.

## What it does

- **Two accounts,** each with its own separate sign-in. A switches.
- **For you, Following, your lists, Explore, bookmarks, likes, profiles, search and replies.**
- **Tabs:** middle-click a tweet, name or tag. **Tweets open** in a popup or a side panel (P switches), or beside a picture in the viewer (R).
- **Views:** list, grid, masonry and a media wall (every picture and video on its own). Grid, masonry and the wall can have margins.
- **Sort** by X's order, newest, most liked, retweeted, viewed, replied or bookmarked. **Filter** by retweets, media, photos, videos, replies, quotes, minimum likes or views, date and words. Each feed and each list remembers its own.
- **Load more:** 100, 500, 2,000 or everything X will give, with progress and Stop. Sorting covers what is loaded.
- **Best of all time** on a profile looks through all their posts with X's search.
- **Like, bookmark, follow, mute, block, add to lists.** It doesn't post, reply, quote or message.
- **Long tweets** are cut like on X, with Show more; past 4 pictures too.
- **Other languages** show in English automatically, with Show original (through Google Translate; can be turned off in Settings).
- **Right-click** a picture or tweet, then a letter: V saves that picture or video.
- **F3** shows X's hidden pages exactly as the app sees them, to check why something isn't loading.
- **Save as** for pictures (full size) and videos (best quality), with X's own file names. GIFs are saved as real .gif files. **Downloads** keeps the history.
- **Problems** lists anything that didn't work, what it was about and why, with Try again.
- **Replies** are joined up as on X, with similar tweets kept separate.
- **Archive:** exports (.json, .html) and the full archive (.zip), as before.

## Install and update

1. Download `Tweet-Browser-v<version>-windows.zip` from the [latest release](https://github.com/Sezekai/tweet-browser/releases/latest) and unzip it where you keep your apps.
2. Run `Tweet Browser\App\Tweet Browser.exe`. No install, no admin rights.
3. **Updating:** press Update in the side menu. It asks first, shows the download, then restarts.

## How it connects

You sign in on X's own page inside the app. That page then runs out of sight, and the app reads the answers it receives. Buttons here press the page's own buttons, once per click.
X's rules forbid automating its website, and an account can be suspended for it. Changes X makes can also break parts of the app.

## Where things live

`%APPDATA%\Tweet Browser`: sign-ins, settings, the tweet details cache (`tweet-browser-cache.json`), themes and `logs`. The logs hold no tweets, names or passwords.

## For the developer

`npm install`, `npm start`, `npm test`. The full test runs the real app against a stand-in for X: `node test/serve.js 8770`, start the app with `TB_DATA`, `TB_X_ORIGIN=http://localhost:8770`, `TB_MEDIA_HOST=localhost:8770`, `TB_TEST_SAVE` and `--remote-debugging-port=9333`, then `python3 test/ui.py 9333 8770 <folder for screenshots>`.

- `main.js`, `preload.js`: the window and the safe bridge to it
- `lib/xlive.js`: accounts and X's hidden pages · `lib/xparse.js`: reads X's answers · `lib/save.js`, `web/gif.html`: Save as, GIFs and the download history (GIF writing by [gifenc](https://github.com/mattdesl/gifenc), MIT)
- `web/index.html`: the tweets, viewer, themes and files · `web/live.js`, `web/live.css`: filters and the live side
