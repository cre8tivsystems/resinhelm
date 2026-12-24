# ResinHelm spike 001: can we hold a stable connection to a Saturn 4 Ultra 16K?

A brief for Claude Code. Read `PRD.md` first. This is a throwaway test, not the start of the product.

## Question to answer

Can one TypeScript process keep live status and one camera stream open through a full print, survive interruptions, and leave the printer in a clean state?

## Build

A command-line program that takes a printer's IP address and:

1. Connects to `ws://<ip>:3030/websocket`, requests status and attributes, and prints changes as readable lines.
2. Reconnects with increasing delays after a dropped connection.
3. Opens the camera at `rtsp://<ip>:554/video` through ffmpeg once the current layer is 3 or higher, keeps it open until the print ends, and counts frames.
4. Records `NumberOfVideoStreamConnected` and `MaximumVideoStreamAllowed` whenever they change.
5. On Ctrl+C or a terminate signal, stops ffmpeg gracefully, waits for it to exit, then closes the connection.
6. Writes a timestamped log of messages and events to a local folder that git ignores.

Also include a separate discovery command: broadcast `M99999` to UDP port 3000 and list the replies.

## Limits

- **Send only these commands:** 0 (status), 1 (attributes) and, if the camera needs it, 386 (video stream).
- Do not start, pause, stop, upload, delete, rename or change any setting. Block other command numbers in code.
- Never force-kill ffmpeg in normal operation. If it hasn't exited after 10 seconds, log that and ask the operator before killing it.
- Do not run a second camera viewer except in test 5.
- Do not copy code from GPL, AGPL or unlicensed projects.
- Check current documentation for any library before using it, and keep dependencies few.
- No web interface, database, login or Docker yet.

## Tests

Close ChituManager, the Matrix app and other camera viewers first. Note the printer's firmware version.

| # | Test | Pass |
|---|---|---|
| 1 | Discover the printer, then connect by IP | Both work, or discovery's failure is explained |
| 2 | Watch a full print from start to finish | Status is never stale for more than 60 seconds while connected |
| 3 | Hold the camera from layer 3 to the end of that print | Frames keep arriving; any gap over 30 seconds is logged |
| 4 | Stop and restart the program 10 times while idle | The stream count returns to its starting value every time |
| 5 | Open one extra viewer, then close it normally | The count rises, then returns |
| 6 | Turn the printer off and on while idle | The program reconnects without being restarted |
| 7 | Disconnect the computer's network for two minutes | The program reconnects; record what happens to the stream count |

For test 4, if the camera is unavailable while idle, record that and repeat it during a print you can afford to lose.

Run the first full test on a print that doesn't matter. If the stream count gets stuck, wait until the printer is idle before power-cycling it.

## Hand back

Write `SPIKE-001-RESULTS.md` with:

- Pass, fail or not run for each test, with evidence from the logs
- Firmware version and stream limits
- Any behaviour that differs from the PRD's "Known printer behaviour" table
- Whether command 386 was needed
- A recommendation: go ahead, go ahead with changes, or stop

Also save a few message samples for the simulated printer. **Before committing them, replace IP addresses, mainboard IDs, connection IDs, printer names and file names with made-up values.** Do not commit raw logs or camera images.
