# Screen Shame

An installable web app (PWA) for iPhone and Android that shames you for your screen time with your own audio, video, emojis and roasts.

## What it does

- Sets a daily limit for the whole phone, plus limits per app.
- Shames you at three levels: Warning (at the limit), Detention (1.5 times) and Parents called (twice).
- Trains one specific habit: the app, when it happens, what you do instead, and off-limits hours. The limit drops weekly, and you move on only after keeping 5 of 7 days.
- Gives you a puppy or kitten that grows only on kept days, over 28 of them, and watches when you get shamed.
- Lets you customise each level: roast lines, phone voice or your own recording, a full-screen video, and an emoji storm.
- Takes screen time by typing, by timer, or by reading a screenshot of your phone's screen time page.
- Can shame you when you leave an app, using a Shortcuts (iPhone) or MacroDroid (Android) automation that opens `?caught=AppName`.

## What it can't do

Neither iOS nor Android lets a web app read screen time, block other apps, or run in the background. Automatic totals would need a native app.

## Host it

In the repo, open Settings, then Pages, choose "Deploy from a branch", and pick `main` and `/ (root)`. There is no build step. On GitHub's free plan the repo must be public for Pages.

## Run it locally

    python3 -m http.server 8000

Then open http://localhost:8000.

## Privacy

Settings, history, recordings and videos stay in the browser on your device. There is no server or account. Reading a screenshot downloads the Tesseract.js text reader from jsDelivr; the picture itself is not uploaded.

When you change any file, raise the version in both places: `CACHE` and `?v=` in `sw.js`, and `?v=` in `index.html`.

Fonts: Kalam and Mukta, SIL Open Font License.
