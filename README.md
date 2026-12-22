# Mullo

Mullo turns conversations and voice notes into a transcript, a title, a summary and action items.
The hosted app is at [mullo.app](https://mullo.app).

This repository holds the code of Mullo's **web, Android phone and iPhone apps**.

## What is not here

- **Mullo's server:** the AI, plans and payments, the database and the website.
- **The watch apps** (Wear OS and Apple Watch). The phone apps still contain the code that receives a
  recording from a watch.
- **Requests to Claude, and Dictate for Windows.** Small stand-in files switch those parts off, so the
  rest runs. A few screens and labels that belong to them are still in the code.

So this code shows what the web and phone apps do on your device and what they send. It does not show
what happens on Mullo's server.

## What's in it

- `app/`: the web app (vanilla ES modules, no dependencies). Every shipped file is listed in
  `deploy-manifest.json`.
- `android/`: the Android phone app.
- `ios/`: the iPhone app (built on a Mac with XcodeGen).
  Both phone apps open the hosted web app at `mullo.lizai.io`, not your copy of `app/`. To use your own,
  change that address in the code.
- `scripts/`: build and local server.

## Run it locally

Node 22 or newer. No `npm install`: there are no dependencies.

```bash
npm run dev      # http://localhost:5173, with the production security headers
npm run build    # checks the file list and writes dist/
```

Without Mullo's server, notes are saved on the device and simple offline rules write the summary.

**Android:** `npm run build:android` needs a JDK and the Android SDK.
**iPhone:** `cd ios && xcodegen && open Mullo.xcodeproj`, then pick your own signing team.
The account addresses and sign-in ids in both apps are placeholders (`YOUR-...`): put in your own.

## License

GNU Affero General Public License v3 (`AGPL-3.0-only`, see `LICENSE` and `NOTICE`).
Copyright (C) 2026 LizAI Studios. If you share a changed version, or run one as a service for other
people, you must offer them your source code under the same license. The Mullo and lizai names, logos
and icons are not part of the license: a fork needs its own.

Found a weakness? Email hello@mullo.app, not a public issue: see `SECURITY.md`.
