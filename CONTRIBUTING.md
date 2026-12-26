# Contributing to ResinHelm

## Set up

You need Git, Node.js 22.18 or newer, and Chrome or Edge. The tests open the web page in that browser, without showing it.

| Task              | Command         |
| ----------------- | --------------- |
| Install           | `npm ci`        |
| Start the service | `npm start`     |
| Run all checks    | `npm run check` |

`npm start` builds the web page, then serves it at http://127.0.0.1:4780. Only your own computer can connect, unless you [set it up for your network](README.md#use-it-from-other-computers). Set `RESINHELM_PORT` to use another port.

`npm run check` runs type checking, linting, the web build and the tests. The same command runs on every pull request, on Linux and Windows. `npm run format` fixes formatting.

While you work on the page, run `npm run dev` in one terminal and `npm run dev:web` in another. Both reload when you save. `dev:web` expects the service on its default port.

## Simulated printer

`npm run simulator` starts a simulated SDCP 3 printer on your own computer, on the usual printer port. It plays a full print every 30 seconds. Add `-- finish`, `-- power-cycle` or `-- silent` to play something else.

To use the service with it, set `RESINHELM_SIMULATOR=1` before `npm start`. The service then contacts only this computer, never a real printer, and keeps a separate list of printers.

The simulated printer has a camera with test pictures. It doesn't need ffmpeg: `src/simulator/fake-ffmpeg.ts` takes its place, also in the tests.

## Docker image

`docker compose up --build` builds the image from your files and starts it. The checks do the same on every pull request, on Linux. `.dockerignore` lists the files that the image may contain, so add a new one there if the service needs it.

## API

[`docs/openapi.json`](docs/openapi.json) describes the API. It is made from the routes and from the schemas in `src/shared/api.ts`. After changing either, run `npm run openapi` and commit the file. A test fails if you forget.

## Data folder

Saved printers go in `data`, which git ignores. Set `RESINHELM_DATA` to use another folder. The files contain printer IDs, addresses, and hashes of the password and API tokens, so don't share them.

## Layout

- `src/server`: the service. Everything specific to SDCP 3 stays in `src/server/printers/sdcp3*`, behind the interface in `driver.ts`
- `src/server/camera`: opens each camera once with ffmpeg, and shares the pictures
- `src/simulator`: the simulated printer
- `src/web`: the web page. It uses only the public API
- `src/shared`: API types used by both
- `spikes`: throwaway experiments. Product code must not import from here, and the linter checks this

## Rules

- **One issue per pull request.** Show how each "Done when" item is met.
- **Ask before adding a library.** Say in one sentence why it is needed.
- **Use the simulated printer** for development and tests.
- **Keep private data out.** This repository is public. Don't include IP addresses, printer IDs, print file names or raw logs, in code, issues or pull requests.

## Licensing

ResinHelm uses the MIT license. Reuse code only from projects with compatible licenses such as MIT, and keep their notices. You may look at GPL, AGPL and unlicensed projects, including the original ChitUI, to learn what exists. Do not copy their code.
