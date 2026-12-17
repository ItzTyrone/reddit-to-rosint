# reddit-to-rosint

A Tampermonkey userscript that instantly redirects age-gated, hidden-history, empty, private, suspended, or blocked Reddit profiles to a Rosint archive search for that username.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) (or a compatible userscript manager).
2. Open the raw script and confirm the install:
   <https://raw.githubusercontent.com/ItzTyrone/reddit-to-rosint/main/reddit-to-rosint.user.js>
3. Visit any Reddit profile as usual.

## What it does

- Detects profiles Reddit won't show you: age gates (`/age/provide`, `/over18`), hidden history, empty profiles, private/suspended/blocked accounts.
- Redirects to `https://rosint.dev/?u=<username>` using `location.replace()`, so the Back button doesn't bounce you in a loop.
- Works on old and new Reddit (`reddit.com`, `www`, `old`, `new`, `sh`).
- Adds a "Open profile on Rosint" button when a profile page is detected but no automatic redirect fires.
- Adds a Tampermonkey menu command to open the current profile on Rosint manually.

## Notes

- Detection is heuristic. If a profile loads normally, the script does nothing.
- The redirect only fires once per profile view; there is no toast or confirmation prompt.

## Version

1.0.1
