WHY THIS FOLDER IS EMPTY, AND WHERE THE APP ACTUALLY GOES
=========================================================

Do NOT put the Windows app in this folder if your project is in git.

GitHub REFUSES any single file over 100 MB, and the app is about
105 MB. GitHub Desktop reports it and the push fails. Putting it here
is the one thing that will stop you deploying.

The server already expects it to live somewhere else. Host it as a
GitHub RELEASE asset — free, up to 2 GB per file, and not part of the
repository — then set one setting in Render:

    APP_DOWNLOAD_URL = https://github.com/<you>/<repo>/releases/download/v1.0.0/HireAlien-Windows.zip

When APP_DOWNLOAD_URL is set, the download buttons on your site point
straight at it, and this folder is not used at all. Full steps with
screenshots of where to click are in COMPLETE-MANUAL.md, Part 8.

ALREADY TRIED TO COMMIT IT?
---------------------------
A .gitignore rule only ignores files git is NOT yet tracking. If the
app was added before the rule existed, git keeps tracking it and the
push keeps failing. Untrack it without deleting your copy:

    git rm --cached website/downloads/HireAlien-Windows.zip
    git commit -m "Stop tracking the app installer"

Then push. The file stays on your computer; git stops carrying it.

IF YOU ARE NOT USING GIT
------------------------
If you upload to Render by hand rather than from GitHub, a file here
does work — the server serves it from /downloads/. But a GitHub Release
is still better: your server does not have to carry 105 MB, and every
deploy is faster.

BUILDING THE APP YOURSELF
-------------------------
Build on the matching machine; a Windows .exe cannot be built on Linux
or a Mac.

    cd desktop-app
    npm install
    npm run build:win

The filenames the download buttons look for are exactly:

    HireAlien-Setup.exe        (installer)
    HireAlien-Windows.zip      (portable: unzip and run)
    HireAlien.dmg              (Mac)
    HireAlien.AppImage         (Linux)
