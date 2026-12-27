# ResinHelm: product requirements

**Status:** draft for the first release (v0.1)
**License:** MIT
**Repository:** https://github.com/cre8tivsystems/resinhelm

## Problem

FDM printers running Klipper have Moonraker (an API) and Fluidd (a web interface). Networked resin printers such as the Elegoo Saturn 4 Ultra 16K have neither. Existing open source projects each cover part of the gap. None we found combines multiple printers, control, camera, Docker and login on stock firmware.

## Goal

ResinHelm is a small service that anyone can install and run on their own network, which:

1. lets them monitor and control their resin printers in a browser, and
2. exposes a documented API that other software can build on.

It must be useful by itself, with no cloud account.

## Not in the first release

- Print history, statistics and notifications
- Slicing or file conversion
- Plugins
- Printer brands or protocols other than SDCP 3
- Cloud relay or hosted remote access
- Modified printer firmware
- Starting a print (planned soon after v0.1, with a confirmation step)

## First-release requirements

### Printers
- Discover printers by network broadcast.
- Add a printer by IP address. This must work without discovery.
- Rename and remove printers. Saved printers survive a restart.
- Recognise a saved printer by its mainboard ID if its IP address changes.

### Status
- Show every printer on one page: state, file name, progress, current and total layers, time remaining, temperatures and errors.
- Push changes to the browser without a page refresh.
- Show clearly when a printer is offline and when its data was last updated.
- Show a separate "preheating" state while a job waits at layer 0 for the vat to warm up. The 16K can sit there for minutes on a cold vat. Exposing the first layer is also reported as layer 0, and counts as printing.

### Camera
- Open at most one stream per printer and share it with all viewers.
- Release the stream cleanly when the last viewer leaves and when the service stops.
- Show the printer's stream count and explain when only a power cycle will recover it.

### Files
- List, upload and delete files, with upload progress and cancel.
- Report an upload as ready only when the printer has finished checking it.

### Control
- Pause, resume and stop. Stop asks for confirmation.
- Report success only after the printer's state confirms it.

## Architecture

TypeScript throughout.

```
Browser UI ----\
                >-- public API -- core (state, camera, auth) -- driver interface --+-- SDCP 3 driver -- printers
Other clients -/                                                                   +-- simulated printer
```

Rules:

1. **The web interface uses only the public API.** No private endpoints.
2. **Protocol details stay in the driver.** The API uses its own vocabulary, not SDCP codes. Unknown codes are reported as `unknown` with the raw value in a diagnostics field.
3. **The service holds the only connection it needs to each printer.** Clients never connect to a printer through it directly.
4. **A simulated printer ships in the repo** and backs the automated tests.

### API outline

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/printers` | List printers with current status |
| POST | `/api/v1/printers` | Add by IP address |
| PATCH, DELETE | `/api/v1/printers/{id}` | Rename, remove |
| POST | `/api/v1/discovery` | Search the network |
| GET | `/api/v1/printers/{id}/camera` | Shared live stream, as JPEG pictures |
| GET, POST | `/api/v1/printers/{id}/files` | List, upload |
| DELETE | `/api/v1/printers/{id}/files/{fileId}` | Delete |
| POST | `/api/v1/printers/{id}/pause`, `/resume`, `/stop` | Control |
| GET | `/api/v1/events` | Live updates |
| GET, POST, DELETE | `/api/v1/session` | Check the login, log in, log out |
| GET, POST | `/api/v1/tokens` | List, create API tokens |
| DELETE | `/api/v1/tokens/{id}` | Revoke an API token |
| GET | `/api/v1/health` | Service health |

The API is described in an OpenAPI file in the repo: [`openapi.json`](openapi.json). Breaking changes need a new version prefix.

### Draft printer states

`offline`, `not_ready`, `idle`, `preparing`, `preheating`, `printing`, `pausing`, `paused`, `stopping`, `stopped`, `complete`, `transferring`, `checking_file`, `cleaning_or_testing`, `error`, `unknown`

## Security

The printers accept commands from anyone on the network without a login, so the service must not widen that exposure.

- By default, listen only on the local computer. Login is optional in this mode.
- Refuse to listen on the network until a password is set. No default password.
- Require authentication on every route and live connection except login and health. The page's own files are open too, because the login form is one of them.
- Offer revocable API tokens for other software.
- Check the request origin so that other websites open in the user's browser can't send commands.
- Do not offer a pass-through for raw printer commands.
- Document how to use HTTPS through a reverse proxy or tunnel. Do not recommend exposing the service directly to the internet.

## Running it

- **Local:** one command, with documented prerequisites.
- **Docker:** one image and a Compose example.
- Discovery uses a network broadcast, so the Docker example uses host networking. Adding by IP is the documented fallback.
- Settings live in one data folder, mounted as a volume in Docker.
- On shutdown, close camera streams before exiting. The container's stop timeout must allow for this.

## Known printer behaviour

Most of these came from other projects' published notes and code, mainly from one 16K on firmware V1.5.6. The "Checked" column shows what [spike 001](SPIKE-001-RESULTS.md) and the [status test](STATUS-TEST-RESULTS.md) found on our Saturn 4 Ultra 16K with firmware V1.5.9. **Confirm anything marked "Not tested" before relying on it.**

| Behaviour | Checked | What it means for us |
|---|---|---|
| At most two camera streams are allowed | Reported limit is 2; two at once worked | One shared stream per printer |
| A viewer that leaves without saying goodbye keeps its slot | Yes, after a network drop and after ending ffmpeg by force. A power cycle cleared it. See the [camera slot tests](CAMERA-SLOT-RESULTS.md) | Clean shutdown is a release requirement. After a reconnect, compare the printer's count with our own and warn about a leaked slot |
| A camera session survives a network drop if the viewer keeps waiting | Yes, for 8 minutes 39 seconds | Give ffmpeg a timeout of 15 minutes, so that it can still close its session properly |
| The camera refuses TCP, and each attempt leaks a slot | Yes. A power cycle cleared it | Use UDP only |
| The camera stream's timestamps run about 11 times too fast | Yes | Use arrival time or frame counts |
| Opening the camera in the first few layers can jam it | Not tested. Opening at layer 3 worked | Wait until layer 3 |
| A normal finish reports "stopping" before "complete" | Yes, for about 21 seconds, twice. It never sent "stopped" | Don't report a finished print as stopped |
| The printer reports a self-check after it starts | Yes, for about 20 seconds | Show it as not ready, not as an error |
| Preheating has no documented code. The 16K sends `HeatStatus`, `TempOfTank` and `TempTargetTank`, which the SDCP specification doesn't describe | Fields seen, but only with a warm vat: `HeatStatus` was always 0 and the tank was above its target | Before the first exposure, show preheating when `HeatStatus` is not 0 or the tank is below its target. Confirm this on a cold vat |
| An idle printer still reports its last job, for example layer 969 of 969. So does one that is receiving a file, cleaning its tank or testing its exposure, and the first message of a new print | Yes, except that we haven't run an exposure test. Tank cleaning uses the same code | Show no job in these states |
| Tank cleaning is reported with the code for an exposure test (`CurrentStatus` 3) | Yes | Show one state for both: "Tank cleaning or exposure test" |
| Satellite can be open at the same time | Yes, for almost 7 minutes during a print | No limit is needed for status |
| The release film count goes up by one for each layer | Yes, in one print of 337 layers | Show it as a count with its limit |
| The printer's time estimate can be far off | Yes. About a quarter too high through one print | Call it an estimate |
| One discovery request may get no reply | Yes | Repeat it, and send it from every network adapter |
| A file can be listed before it is ready to print | Not tested | Wait for the printer to leave its transfer state |
| Deleting a missing file still reports success | Not tested | Re-read the file list to confirm |
| File size is not available through the protocol | Not tested | Do not promise it in the interface |
| 128 KiB upload chunks were faster than 1 MiB on one Saturn 4 Ultra | Not tested | Make chunk size a setting and measure |

## Milestones

| Milestone | Done when |
|---|---|
| 0. Hardware test | The brief in `SPIKE-001.md` passes |
| 1. Status | Two or more printers show live status and recover from a power cycle; the simulated printer runs in CI |
| 2. Camera | Two viewers share one stream through a full print with no leaked slots |
| 3. Files and control | Upload, delete, pause, resume and stop work on a real 16K |
| 4. v0.1 release | Login, Docker image, install guide and API reference are done; someone outside the project has installed it |

## Risks

- **Firmware updates change behaviour.** Record tested firmware versions in the README and keep sanitised message samples as test data.
- **Upkeep outgrows available time.** Hold the scope above; say in the README that support is best-effort.
- **Licensing.** Reuse code only from projects with compatible licenses such as MIT, and keep their notices. Use GPL, AGPL and unlicensed projects, including the original ChitUI, only to learn what exists. Do not copy their code.

## Open questions

1. Which firmware versions our test printers run

## References

- SDCP 3 specification: https://github.com/cbd-tech/SDCP-Smart-Device-Control-Protocol-V3.0.0
- Notes from a real 16K (MIT): https://github.com/alfiedennen/sdcp-saturn-4-ultra
- Home Assistant integration (MIT): https://github.com/danielcherubini/elegoo-homeassistant
- stl-library, source of the upload measurements (MIT): https://github.com/codeStev/stl-library
