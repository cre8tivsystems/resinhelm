# ResinHelm

Watch your networked resin printers from a browser, on your own network and without a cloud account. Other software can use the same documented API.

**This is an early version.** It shows live status for several printers. The camera, files and print control are planned. Support is best-effort.

## Tested printers

| Printer | Firmware | Tested |
|---|---|---|
| Elegoo Saturn 4 Ultra 16K | V1.5.9 | Status. See the [results](docs/STATUS-TEST-RESULTS.md) |

Other printers that use version 3 of the SDCP protocol may work, but nobody has tested them with ResinHelm.

## Install

Use Docker on Linux. On Windows and macOS, install without Docker.

First get the files, with Git or with **Code > Download ZIP** on GitHub:

```
git clone https://github.com/cre8tivsystems/resinhelm.git
```

Then open a terminal in the `resinhelm` folder.

### Without Docker

You need [Node.js](https://nodejs.org) 22.18 or newer.

```
npm ci; npm start
```

This installs what ResinHelm needs in its own folder and starts it. Press Ctrl+C to stop. Next time, `npm start` is enough.

On Windows, use PowerShell. The old Command Prompt (`cmd`) doesn't understand the `;`, so there you run `npm ci` first and then `npm start`.

### With Docker on Linux

You need Docker Engine with the Compose plugin.

```
docker compose up -d
```

This builds the image and starts ResinHelm, also after a reboot. `docker compose logs` shows what it is doing, and `docker compose down` stops it.

Docker Desktop is not recommended. Its containers don't share the computer's network by default. In our test on Windows, adding a printer by IP address worked, but the search found nothing and the page did not open.

## Add your printers

1. Open http://127.0.0.1:4780 on the same computer.
2. Search the network, or type the printer's IP address if the search doesn't find it.

If neither works, check that the printer is on and on the same network, and that a firewall doesn't block ResinHelm.

## Use it from other computers

Until you set a password, only the computer that runs ResinHelm can open it.

1. Set a password of at least 12 characters:
   - Without Docker: `npm run password`
   - With Docker: `docker compose run --rm resinhelm npm run password`
2. Set `RESINHELM_HOST` to `0.0.0.0`, which means every network the computer is on:
   - Without Docker, on Windows (PowerShell): `$env:RESINHELM_HOST = "0.0.0.0"`
   - Without Docker, on Linux or macOS: `export RESINHELM_HOST=0.0.0.0`
   - With Docker: put the line `RESINHELM_HOST=0.0.0.0` in a file named `.env`, next to `compose.yaml`
3. Start ResinHelm again, so that the new password and address take effect:
   - Without Docker: `npm start`, in the same terminal
   - With Docker: `docker compose up -d --force-recreate`
4. On the other computer, open `http://`, the address of the computer that runs ResinHelm, and `:4780`. You may have to allow the port in its firewall.

From then on you also need the password on the computer itself. A login lasts 14 days, or until ResinHelm restarts. After 10 wrong passwords within a minute, an address has to wait.

If you forget the password, set a new one the same way and restart. API tokens keep working after that, so revoke the ones you no longer want.

### HTTPS

ResinHelm uses plain HTTP, so others on the same network could read the password and tokens. For HTTPS, put a reverse proxy on the same computer in front of it. Leave `RESINHELM_HOST` unset, and don't set it to `0.0.0.0`, so that other computers can connect only through the proxy. You still need to set a password.

For example, with [Caddy](https://caddyserver.com) and a name that your network knows:

```
resinhelm.example.com {
	tls internal
	reverse_proxy 127.0.0.1:4780
}
```

With `tls internal`, Caddy makes its own certificate. Each device shows a warning until you [install Caddy's root certificate](https://caddyserver.com/docs/running#local-https-with-systemd) on it.

Another proxy must pass on the original `Host` header, otherwise ResinHelm takes its own page for another website. Requests without an `Origin` header, which most other software sends, skip that check. Only the login or token protects those, so the proxy must not add either by itself.

**Don't make ResinHelm reachable from the internet.**

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `RESINHELM_HOST` | Address to listen on | `127.0.0.1`, this computer only |
| `RESINHELM_PORT` | Port to listen on | `4780` |
| `RESINHELM_DATA` | Folder for everything ResinHelm saves. With Docker, always the `data` volume | `data` in this folder |

The data folder contains printer IDs and addresses, and hashes of the password and API tokens. Don't share it.

## Update

Get the new files with `git pull`, then run `npm ci; npm start`, or `docker compose up -d --build`. Saved printers, the password and API tokens are kept. If you downloaded a ZIP and don't use Docker, copy the `data` folder to the new folder.

## API

[`docs/openapi.json`](docs/openapi.json) describes the API. Once you have set a password, other software needs an API token. Create one on the page after logging in, and send it with every request:

```
Authorization: Bearer resinhelm_...
```

## More

[`CONTRIBUTING.md`](CONTRIBUTING.md) explains how to work on ResinHelm, and [`docs/PRD.md`](docs/PRD.md) what it should become. ResinHelm uses the [MIT license](LICENSE).
