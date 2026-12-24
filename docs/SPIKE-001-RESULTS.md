# Spike 001 results

**Status: complete. Go ahead, with changes.** Brief: [`SPIKE-001.md`](SPIKE-001.md). How to run each test: [`spikes/001-connection/README.md`](../spikes/001-connection/README.md).

**Setup:** Saturn 4 Ultra 16K, firmware V1.5.9, protocol V3.0.0, tested from a Windows PC on the same network on 2026-12-24.

| # | Test | Result |
|---|---|---|
| 1 | Discover, then connect by IP | **Pass** |
| 2 | Status through a full print | **Pass.** 969 layers, 0 dropped connections, longest silence 10.3 seconds |
| 3 | Camera from layer 3 to the end of a print | **Pass.** 239,779 frames in 2 hours 13 minutes, longest gap 0.9 seconds |
| 4 | Ten restarts while idle | **Pass.** 10 of 10 returned to 0 slots |
| 5 | Second viewer | **Pass.** Twice, the count went 0, 1, 2, 1, 0 |
| 6 | Printer power cycle while running | **Pass.** Reconnected by itself after 29 seconds |
| 7 | Two-minute network drop | **Pass, but one camera slot leaked.** Status and camera both came back by themselves |

## Findings

**Discovery needs retries.** Broadcast discovery, and once a lookup by IP, got no reply when the question was sent once through one network adapter. It worked after we repeated the question and sent the broadcast from every adapter. We don't know which change fixed it.

**The camera works over UDP, at about 30 frames a second.** Command 386 was not needed.

**The camera refuses TCP, and each refused attempt leaks a slot.** ffmpeg reported "Nonmatching transport in server reply". Two attempts took the count from 0 to 2 of 2, and it was still 2 when the run ended about 35 seconds later. The count was back to 0 after a printer restart. Never request TCP, and never retry after a failed open that raised the count.

**Stopping ffmpeg with `q` on Windows releases the slot.** It worked in all 15 UDP sessions, including the full print.

**Packet loss comes and goes.** In the ten idle runs of 45 seconds, the counts were 194, 35, 0, 0, 0, 0, 0, 284, 1 and 5. One session during a print lost about 102. The cause is unknown. Those runs counted frames without checking the picture.

**A second viewer works and releases its slot.** The second viewer was ffmpeg over UDP, not ffplay, and it ended normally both times. The first viewer kept running throughout: its longest gaps between frames were 1 and 0.6 seconds, and it missed 7 and 135 packets.

**A network drop leaks a camera slot.** ffmpeg gave up about 16 seconds after the last frame and could not tell the printer it was leaving. The connection was down for about 3.5 minutes, partly because retries are up to 30 seconds apart. When it returned, the printer still counted the old viewer. The program opened a new stream, which made 2 of 2, and later closed it cleanly, but the old slot stayed in use. It was still in use about 18 minutes after the drop. Two drops with the camera open could therefore block the camera until a power cycle.

**The test program did not notice that leak.** It checks for a stuck slot only after an attempt that got no frames, and this one had frames before the drop.

**The picture looked clean, even around lost packets.** The video is 1280x720 H.264. In test 5 the second viewer decoded 900 frames in about 30 seconds and missed 118 packets. About 15 frames were dropped. No damage was visible in the frames we looked at just before and after the losses. The scene was almost still, which could hide damage.

**The stream's timestamps run about 11 times too fast.** Each frame is stamped about 0.367 seconds after the last, but frames arrive about 30 times a second. A 60-second recording limit therefore stopped after about 6 seconds. Use the arrival time or a frame count, not the stream's own clock.

**A new viewer can join between keyframes.** ffmpeg then reports a missing PPS and shows nothing until the next keyframe. Copying the stream straight to an MKV file produced a file that would not decode; decoding and re-encoding worked.

**One connection and one camera session lasted the whole print.** The program ran for 2 hours 18 minutes. The camera opened at layer 3, never had to reopen, and closed by itself when the print ended. The slot count returned to 0 within 12 seconds. The camera missed 253 packets over the print.

**The picture was clean mid-print.** With the operator's agreement, a second viewer was opened once at about layer 200 for 900 frames. The 12 frames we looked at were clean while the plate moved. That viewer missed no packets, so it doesn't show what loss looks like during movement. The slot count went 1, 2, 1.

**A power cycle needs no help.** The program noticed the loss, failed two connection attempts, and connected on the third. The printer then reported self-check for about 20 seconds before idle. The slot count was 0 before and after. A client should treat self-check as "not ready", not as an error.

**A normal finish passes through "stopping".** After the last layer the print status went to 7 (stopping) for about 21 seconds, then to 9 (complete) as the printer became idle. Status 7 alone does not mean that someone stopped the print.

**The first picture took 3.3 to 3.7 seconds** in the ten runs after the printer restart. It took 9 to 10 seconds in the two sessions before it. The cause of the difference is unknown.

## Not known yet

- Whether a slot leaked by a network drop ever frees itself, and whether a power cycle clears it. A power cycle did clear the slots leaked by TCP
- Whether a longer ffmpeg timeout would let it survive a short outage and still release its slot
- Whether opening the camera before layer 3 causes problems. We did not try it
- How visible the packet loss is when the picture is moving

## Recommendation

**Go ahead, with changes.** One program held live status and one camera stream through a full print and left the printer clean. It also recovered from a power cycle and a network drop. The leaked slot after a network drop is the main risk, and the camera design needs to allow for it:

1. **Track our own viewers against the printer's count.** After a reconnect, a count higher than our own means a slot has leaked. Show this to the user.
2. **Protect the last free slot.** If a slot has leaked, warn before opening the camera again, because another drop could block it until a power cycle.
3. **Test a longer ffmpeg timeout** before building the camera. If ffmpeg can wait out a short outage, it may keep its slot or release it properly.
4. **Use UDP only,** share one stream per printer, and always stop ffmpeg by asking it to quit.
5. **Ignore the stream's own timestamps,** and re-encode or repair the stream before recording it.
6. **Repeat discovery requests on every network adapter,** and keep adding by IP as the fallback.

## Differences from the PRD

The "Known printer behaviour" table in [`PRD.md`](PRD.md) has been updated with what we confirmed, what we added and what is still untested.
