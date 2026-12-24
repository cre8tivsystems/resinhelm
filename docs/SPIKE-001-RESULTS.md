# Spike 001 results

**Status: in progress.** Brief: [`SPIKE-001.md`](SPIKE-001.md). How to run each test: [`spikes/001-connection/README.md`](../spikes/001-connection/README.md).

**Setup:** Saturn 4 Ultra 16K, firmware V1.5.9, protocol V3.0.0, tested from a Windows PC on the same network on 2026-12-24.

| # | Test | Result |
|---|---|---|
| 1 | Discover, then connect by IP | **Pass** |
| 2 | Status through a full print | Not run. Short sessions during a print worked |
| 3 | Camera from layer 3 to the end of a print | Not run. A 45-second session during a print worked |
| 4 | Ten restarts while idle | **Pass.** 10 of 10 returned to 0 slots |
| 5 | Second viewer | Not run |
| 6 | Printer power cycle while running | Not run |
| 7 | Two-minute network drop | Not run |

## Findings so far

**Discovery needs retries.** Broadcast discovery, and once a lookup by IP, got no reply when the question was sent once through one network adapter. It worked after we repeated the question and sent the broadcast from every adapter. We don't know which change fixed it.

**The camera works over UDP, at about 30 frames a second.** Command 386 was not needed.

**The camera refuses TCP, and each refused attempt leaks a slot.** ffmpeg reported "Nonmatching transport in server reply". Two attempts took the count from 0 to 2 of 2, and it was still 2 when the run ended about 35 seconds later. The count was back to 0 after a printer restart. Never request TCP, and never retry after a failed open that raised the count.

**Stopping ffmpeg with `q` on Windows releases the slot.** It worked in all 12 UDP sessions.

**Packet loss comes and goes.** In the ten idle runs of 45 seconds, the counts were 194, 35, 0, 0, 0, 0, 0, 284, 1 and 5. One session during a print lost about 102. The cause is unknown. Frames are counted without checking the picture, so these runs don't show how the video looks.

**The first picture took 3.3 to 3.7 seconds** in the ten runs after the printer restart. It took 9 to 10 seconds in the two sessions before it. The cause of the difference is unknown.

## Not known yet

- Whether status and camera stay up through a whole print
- Whether an interrupted network connection leaks a slot
- How visible the packet loss is

## Recommendation

Pending tests 2, 3, 5, 6 and 7.
