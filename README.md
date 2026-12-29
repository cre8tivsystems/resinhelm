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

Docker Desktop runs containers in a virtual machine with its own network. ResinHelm therefore needs a different Compose file here, `compose.desktop.yaml`. You don't have to change any Docker Desktop settings, and "Enable host networking" can stay off. Docker Compose must be version 2.24.4 or newer, which `docker compose version` shows.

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
- **At most 10 cameras can be open at once,** because printers send their pictures to a fixed set of ports, `14780` to `14799` (UDP). Windows Firewall blocks them until you [allow them](#allow-it-in-windows-firewall).
- **ResinHelm runs only while Docker Desktop does.** To have it after a reboot, let Docker Desktop start when you sign in.

This was tested on Windows with a real printer. On macOS nobody has tried it yet.

#### Allow it in Windows Firewall

On a network that Windows calls private, as most home networks should be, Windows Firewall can block the camera and other devices even though Docker is allowed. Open **Terminal (Admin)** from the Start button's right-click menu, and run the lines you need in PowerShell:

```powershell
# The camera
New-NetFirewallRule -DisplayName "ResinHelm camera" -Direction Inbound -Action Allow -Protocol UDP -LocalPort 14780-14799 -Profile Private -RemoteAddress LocalSubnet
# Other devices, with HTTPS
New-NetFirewallRule -DisplayName "ResinHelm HTTPS" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 80,443 -Profile Private -RemoteAddress LocalSubnet
```

They let in only devices on your own network, for any program that uses these ports. `Remove-NetFirewallRule -DisplayName "ResinHelm*"` removes them again.

## Add your printers

1. Open http://127.0.0.1:4780 on the same computer.
2. Search the network, or type the printer's IP address if the search doesn't find it. With Docker Desktop, always type the address.

If neither works, check that the printer is on and on the same network, and that a firewall doesn't block ResinHelm.

## Watch the camera

Select **Show camera** on a printer. The first picture can take 10 seconds. Everyone who watches shares one stream, and it closes when the last one leaves.

- **During the first layers the camera can't be opened,** because that is said to jam it. It works from layer 3. A camera that is already open stays open.
- **The printer allows only two streams.** ResinHelm uses at most one, and shows how many are in use.
- **A stream can get stuck,** for example after a crash or a power cut to the computer that runs ResinHelm. It then counts as in use although nobody watches. If no other program shows the camera, only switching the printer off and on frees it. Wait until no print is running.
- **If no picture ever appears,** a firewall may block it. Printers send pictures by UDP, to the computer that runs ResinHelm. With Docker Desktop on Windows, [allow it](#allow-it-in-windows-firewall). Such a stream can stay in use for up to 45 minutes after you hide it. Let it end before you stop ResinHelm, otherwise it gets stuck.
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

ResinHelm uses plain HTTP, so others on the same network could read the password and tokens. With HTTPS they can't. The Compose files contain [Caddy](https://caddyserver.com), a web server that adds it. It is off until you turn it on.

#### With Docker

1. Choose the address that the other devices will use:
   - The IP address of the computer that runs ResinHelm is simplest. Give the computer a fixed address in your router, often called a DHCP reservation.
   - A name works only if your network knows it. Many routers let you add one, under a title such as "local DNS".
2. Set a password, if you haven't yet: `docker compose run --rm resinhelm npm run password`
3. Put these lines in the `.env` file next to `compose.yaml`, with your own address or name. Keep a `COMPOSE_FILE` line. **Remove any `RESINHELM_HOST` line,** otherwise other devices can still connect without HTTPS:
   ```
   COMPOSE_PROFILES=https
   RESINHELM_NAME=192.168.1.50
   ```
4. Start it: `docker compose up -d --force-recreate`
5. Copy Caddy's root certificate out of its container:
   ```
   docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt resinhelm-root.crt
   ```
6. Install `resinhelm-root.crt` on each device, as described below. Until then the browser shows a warning.
7. On the device, open `https://` and your address or name, such as `https://192.168.1.50`. **Don't add `:4780`:** that port has no HTTPS.

Caddy uses ports 80 and 443 (TCP) of the computer, so no other program can use them. You may have to allow both in its firewall, on Windows [like this](#allow-it-in-windows-firewall). Port 80 only leads to HTTPS.

#### Install the certificate on a device

| Device | How |
|---|---|
| Windows | In PowerShell: `Import-Certificate resinhelm-root.crt -CertStoreLocation Cert:\CurrentUser\Root`, and confirm |
| macOS | Open the file, which adds it to Keychain Access. Open it there, and under **Trust** choose **Always Trust** |
| iPhone, iPad | Send yourself the file and open it. Install the profile in Settings, then turn it on under **General > About > Certificate Trust Settings** |
| Android | In Settings, search for "CA certificate", and choose the file |
| Linux | In the browser's settings, search for "certificates", and import it as an authority |

Restart the browser afterwards. Firefox may need the file in its own settings too.

A device that trusts this certificate trusts every website that its key signs for. The key is in the `caddy` volume, so keep that private. The certificate lasts 10 years. Removing the volume, for example with `docker compose down --volumes`, makes a new one that you have to install again.

#### Without Docker, or with another proxy

Put a reverse proxy on the same computer in front of ResinHelm. Set a password, and leave `RESINHELM_HOST` unset. For example, with Caddy and a name that your network knows:

```
resinhelm.example.com {
	tls internal
	reverse_proxy 127.0.0.1:4780
}
```

With `tls internal`, Caddy makes its own certificate, and you install [its root certificate](https://caddyserver.com/docs/running#local-https-with-systemd) on each device.

Another proxy must pass on the original `Host` header, otherwise ResinHelm takes its own page for another website. Requests without an `Origin` header, which most other software sends, skip that check. Only the login or token protects those, so the proxy must not add either by itself. When a viewer leaves, the proxy must also close its connection to ResinHelm, otherwise the camera stays open.

Behind any proxy, all devices count as one address when someone enters too many wrong passwords.

**Don't make ResinHelm reachable from the internet.**

## Settings

| Variable | Meaning | Default |
|---|---|---|
| `RESINHELM_HOST` | Address to listen on | `127.0.0.1`, this computer only |
| `RESINHELM_PORT` | Port to listen on. If you change it, use it instead of `4780` in the addresses in this guide | `4780` |
| `RESINHELM_NAME` | Only for [HTTPS with Docker](#https): the name or IP address that other devices use | `localhost` |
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
