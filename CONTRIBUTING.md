# Contributing to ResinHelm

## Set up

You need Git, Node.js 22.18 or newer, and Chrome or Edge. The tests open the web page in that browser, without showing it.

| Task              | Command         |
| ----------------- | --------------- |
| Install           | `npm ci`        |
| Start the service | `npm start`     |
| Run all checks    | `npm run check` |

`npm start` builds the web page, then serves it at http://127.0.0.1:4780. Only your own computer can connect, unless you [set it up for your network](#password-and-network-use). Set `RESINHELM_PORT` to use another port.

`npm run check` runs type checking, linting, the web build and the tests. The same command runs on every pull request, on Linux and Windows. `npm run format` fixes formatting.

While you work on the page, run `npm run dev` in one terminal and `npm run dev:web` in another. Both reload when you save. `dev:web` expects the service on its default port.

## Simulated printer

`npm run simulator` starts a simulated SDCP 3 printer on your own computer, on the usual printer port. It plays a full print every 30 seconds. Add `-- finish`, `-- power-cycle` or `-- silent` to play something else.

To use the service with it, set `RESINHELM_SIMULATOR=1` before `npm start`. The service then contacts only this computer, never a real printer, and keeps a separate list of printers.

## Password and network use

Without a password, only this computer can connect, and nobody needs to log in. To use the service from other computers:

1. Run `npm run password`, and type a password of at least 12 characters. It is saved as a hash.
2. Set `RESINHELM_HOST` to the address to listen on, for example `0.0.0.0` for every network. The service refuses to start with such an address while no password is set.
3. Start or restart the service.

With a password, everything except the login itself and the health check needs a login, on this computer too. A login lasts 14 days, or until the service restarts. After 10 wrong passwords within a minute, an address has to wait.

If you forget the password, run the command again and restart. API tokens keep working after that, so revoke the ones you no longer want.

Other software uses an API token, which you create on the page after logging in. It sends the token with every request:

```
Authorization: Bearer resinhelm_...
```

The service itself uses plain HTTP, so others on the same network could read the password and tokens. For HTTPS, put a reverse proxy in front of it. The proxy must pass on the original `Host` header, otherwise the service takes its own page for another website. Requests without an `Origin` header, which most other software sends, skip that check. Only the login or token protects those, so the proxy must not add either by itself. Don't make the service reachable from the internet.

## API

[`docs/openapi.json`](docs/openapi.json) describes the API. It is made from the routes and from the schemas in `src/shared/api.ts`. After changing either, run `npm run openapi` and commit the file. A test fails if you forget.

## Data folder

Saved printers go in `data`, which git ignores. Set `RESINHELM_DATA` to use another folder. The files contain printer IDs, addresses, and hashes of the password and API tokens, so don't share them.

## Layout

- `src/server`: the service. Everything specific to SDCP 3 stays in `src/server/printers/sdcp3*`, behind the interface in `driver.ts`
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
