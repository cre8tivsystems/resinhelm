# Spike 001: connection and camera test

A throwaway, read-only test for one SDCP 3 resin printer. It answers one question: can a single program hold live status and one camera stream through a full print, and leave the printer in a clean state? The brief is in [`docs/SPIKE-001.md`](../../docs/SPIKE-001.md).

**What it sends to the printer:** requests for status (0) and attributes (1). With `--video-command` it also switches the camera stream on and off (386). Every other command is refused in `src/sdcp.ts`, so it can't start, stop or change a print.

**Tested so far:** the simulated printer in `test/`, on Linux. All seven tests have also been run on Windows with a real Saturn 4 Ultra 16K (firmware V1.5.9). Results are in [`docs/SPIKE-001-RESULTS.md`](../../docs/SPIKE-001-RESULTS.md).

## Before you start

- Install [Node.js](https://nodejs.org) 22.18 or newer, and [ffmpeg](https://ffmpeg.org/download.html). Check that `node -v` and `ffmpeg -version` both work.
- Use a computer on the same network as the printer. Turn off sleep for the length of the print.
- Close ChituManager, the Matrix app and any other camera viewer.
- Use a print you wouldn't mind losing.

There is nothing to install in this folder to run the test. Run every command from here.

## Commands

```
node src/discover.ts
node src/watch.ts <printer IP>
```

`discover` lists the printers that answer. `watch` shows status and opens the camera from layer 3 until the print ends.

| Option | Use |
|---|---|
| `--camera now` | Open the camera while the printer is idle too. It still waits for layer 3 if a print is running |
| `--camera off` | Status only |
| `--video-command` | Try this if the camera won't open without it |
| `--camera-timeout 300` | Let ffmpeg wait this many seconds for the printer before it gives up. The default is 15 |
| `--seconds 30` | Stop by itself after 30 seconds |

**To stop, press Ctrl+C once and wait for the summary.** Don't close the window or end the program from Task Manager: that can leave a camera slot stuck until the printer is power-cycled.

Each run saves a full log and a summary in `logs/`. That folder is ignored by git because the logs contain IDs, addresses and file names.

## The seven tests

1. **Connect.** Run `discover`, then `watch`. Note the firmware version.
2. **Full print, status.** Start `watch`, then start the print from the printer. At the end, press Ctrl+C. Pass: `longestSilenceWhileConnectedSeconds` is 60 or less. Also note `droppedConnections`.
3. **Full print, camera.** The same run. Pass: `cameraFrames` is high and `cameraUnexpectedExits` is 0. Any gap over 30 seconds is in the log. Note `missedVideoPackets` too: frames are counted without checking the picture, so a high number means some were damaged.
4. **Ten restarts while idle.** Run `node src/watch.ts <printer IP> --camera now --seconds 45` ten times. Pass: `streamCountReturned` is `true` every time.
5. **Second viewer.** With `watch` running and the camera open, run `ffplay -rtsp_transport udp rtsp://<printer IP>:554/video` in another window. Close it by pressing `q` in the video window. Pass: the slot count rises, then returns.
6. **Printer power cycle.** While idle, run `watch --camera off`, then turn the printer off and on. Pass: it reconnects by itself.
7. **Network drop.** With the camera open, disconnect the computer from the network for two minutes. Pass: it reconnects. Note what happens to the slot count: on our printer this left one slot in use.

The slot count is checked every 30 seconds, so give it that long to change.

The camera works over UDP only. A Saturn 4 Ultra 16K on V1.5.9 refused TCP, and each attempt left a slot stuck, so don't try `-rtsp_transport tcp` in other tools either.

If a slot gets stuck, wait until the printer is idle before power-cycling it.

## Sharing results

```
node src/samples.ts logs/<file>.jsonl
```

This writes one example of each message type to `samples/`, with text and timestamps replaced. The folder is ignored by git, so nothing is shared by accident. Read each file, then add the good ones with `git add -f`.

## Working on the code

```
npm ci
npm run typecheck
npm test
```

The camera tests need ffmpeg and are skipped without it.
