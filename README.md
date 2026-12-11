# Liverpool News Inbox

A Championship Manager 00/01 style Liverpool news page. Friends open the link, tap Refresh, and add it to their Home Screen. No Claude or GitHub account needed to use it.

## Set up (once, about 10 minutes, on a computer)

1. Create a free account at github.com, then click New repository. Name it `lfc-inbox`, set it to Public, click Create.
2. On the new repo page click "uploading an existing file". Drag in everything from this folder (index.html, data.json, manifest.webmanifest, the three .png icons, the `scripts` folder and the `.github` folder). Click Commit changes.
   - If the `.github` folder will not upload, click Add file > Create new file, type `.github/workflows/update.yml` as the name, paste in the contents of that file, and commit.
3. Go to Settings > Pages. Under Build and deployment choose Deploy from a branch, branch `main`, folder `/ (root)`, then Save.
4. Go to the Actions tab. If asked, click "I understand my workflows, enable them". Open "Update Liverpool inbox" and click Run workflow once.
5. After a minute or two your page is live at `https://YOUR-USERNAME.github.io/lfc-inbox/`. Send that link to friends.

## Friends: add to Home Screen
- iPhone: open the link in Safari, tap Share, then Add to Home Screen.
- Samsung/Android: open in Chrome, tap the menu, then Add to Home screen or Install app.

## Notes
- The page rebuilds about every 30 minutes. Refresh fetches the newest build.
- If GitHub pauses the schedule after a quiet spell, open Actions and click Run workflow to wake it.
- Headlines come from Google News searches limited to Liverpool FC, Liverpool Echo, Sky Sports and The Athletic, plus Romano and Ornstein coverage. Tables and fixtures come from ESPN's public data. Both are unofficial feeds and could change; if a section stops updating, the page keeps its last good copy.
- It must be opened from the hosted link, not as a downloaded file.
