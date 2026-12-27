# ResinHelm

Watch your networked resin printers from a browser, on your own network and without a cloud account. Other software can use the same documented API.

**This is an early version.** It shows live status and the camera of several printers. Files and print control are planned. Support is best-effort.

## Tested printers

| Printer | Firmware | Tested |
|---|---|---|
| Elegoo Saturn 4 Ultra 16K | V1.5.9 | Status. See the [results](docs/STATUS-TEST-RESULTS.md) |

Other printers that use version 3 of the SDCP protocol may work, but nobody has tested them with ResinHelm.

## Install

On Linux, use Docker. On Windows and macOS, installing without Docker is simplest, because ResinHelm can then search your network for printers. Docker Desktop works too, with a few more steps.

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

To see the camera, also install [ffmpeg](https://ffmpeg.org/download.html), a free program that reads video, and start ResinHelm again:

- Windows: `winget install Gyan.FFmpeg`, then open a new terminal
- macOS, with [Homebrew](https://brew.sh): `brew install ffmpeg`
- Debian or Ubuntu: `sudo apt install ffmpeg`

Everything else works without it. The Docker image already contains it.

### With Docker on Linux

You need Docker Engine with the Compose plugin.

```
docker compose up -d
```

This builds the image and starts ResinHelm, also after a reboot. `docker compose logs` shows what it is doing, and `docker compose down` stops it.

### With Docker Desktop on Windows or macOS

Docker Desktop runs containers in a virtual machine with its own network. ResinHelm therefore needs a different Compose file here, `compose.desktop.yaml`. You don't have to change any Docker Desktop settings, and "Enable host networking" can stay off.

1. Tell Docker to use that file, by creating a file named `.env` next to it:
   - Windows (PowerShell): `Set-Content .env "COMPOSE_FILE=compose.desktop.yaml"`
   - macOS: `echo "COMPOSE_FILE=compose.desktop.yaml" > .env`
2. Set a password of at least 12 characters. It is needed from the start here, because ResinHelm can't tell your own computer from others through Docker's network:
   ```
   docker compose run --rm resinhelm npm run password
   ```
3. Start ResinHelm:
   ```
   docker compose up -d
   ```

Then open http://127.0.0.1:4780 and log in. Only your own computer can connect, until you [allow others](#use-it-from-other-computers).

What is different from the other ways:

- **The search doesn't find printers.** Add each one by its IP address, which the printer shows in its network settings.
- **ResinHelm doesn't notice when a printer's IP address changes.** Elsewhere it searches for the printer and finds it again. Here, give the printer a fixed address in your router, often called a DHCP reservation. If the address did change, add the printer again at the new one. It keeps its name.
- **At most 10 cameras can be open at once,** because printers send their pictures to a fixed set of ports, `14780` to `14799` (UDP). A firewall must let these through.
- **ResinHelm runs only while Docker Desktop does.** To have it after a reboot, let Docker Desktop start when you sign in.

This was tested on Windows with a real printer. On macOS nobody has tried it yet.

## Add your printers

1. Open http://127.0.0.1:4780 on the same computer.
2. Search the network, or type the printer's IP address if the search doesn't find it. With Docker Desktop, always type the address.

If neither works, check that the printer is on and on the same network, and that a firewall doesn't block ResinHelm.

## Watch the camera

Select **Show camera** on a printer. The first picture can take 10 seconds. Everyone who watches shares one stream, and it closes when the last one leaves.

- **During the first layers the camera can't be opened,** because that is said to jam it. It works from layer 3. A camera that is already open stays open.
- **The printer allows only two streams.** ResinHelm uses at most one, and shows how many are in use.
- **A stream can get stuck,** for example after a crash or a power cut to the computer that runs ResinHelm. It then counts as in use although nobody watches. If no other program shows the camera, only switching the printer off and on frees it. Wait until no print is running.
- **If no picture ever appears,** a firewall may block it. Printers send pictures by UDP, to the computer that runs ResinHelm. Such a stream can stay in use for up to 15 minutes after you hide it. Let it end before you stop ResinHelm, otherwise it gets stuck.
- **Stop ResinHelm normally,** with Ctrl+C or `docker compose down`. This closes the cameras, which can take up to 20 seconds.
- **Browsers show about five cameras at once,** because they limit the connections to one address.

## Use it from other computers

At first, only the computer that runs ResinHelm can open it.

1. Set a password of at least 12 characters:
   - Without Docker: `npm run password`
   - With Docker: `docker compose run --rm resinhelm npm run password`
2. Set `RESINHELM_HOST` to `0.0.0.0`, which means every network the computer is on:
   - Without Docker, on Windows (PowerShell): `$env:RESINHELM_HOST = "0.0.0.0"`
   - Without Docker, on Linux or macOS: `export RESINHELM_HOST=0.0.0.0`
   - With Docker: put the line `RESINHELM_HOST=0.0.0.0` in a file named `.env`, next to `compose.yaml`. With Docker Desktop, add it to the `.env` you already have
3. Start ResinHelm again, so that the new password and address take effect:
   - Without Docker: `npm start`, in the same terminal
   - With Docker: `docker compose up -d --force-recreate`
4. On the other computer, open `http://`, the address of the computer that runs ResinHelm, and `:4780`. You may have to allow the port in its firewall.

From then on you also need the password on the computer itself. A login lasts 14 days, or until ResinHelm restarts. After 10 wrong passwords within a minute, an address has to wait. With Docker Desktop, all computers may count as one address.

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
| `RESINHELM_PORT` | Port to listen on. If you change it, use it instead of `4780` in the addresses in this guide | `4780` |
| `RESINHELM_CAMERA_PORTS` | Ports on which printers may send camera pictures (UDP), such as `14780-14799`. Each open camera needs two. Useful with a strict firewall | Any free port |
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
