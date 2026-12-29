# Camera slots: test results

**Design chosen: prevent the leak during network drops, and detect it in the cases that can't be prevented.** Brief: [issue #14](https://github.com/cre8tivsystems/resinhelm/issues/14). Background: [`SPIKE-001-RESULTS.md`](SPIKE-001-RESULTS.md).

**Setup:** one idle Saturn 4 Ultra 16K with firmware V1.5.9, and the test program in `spikes/001-connection` with ffmpeg 9.0.1 over UDP, from a Windows PC on 2026-12-25. Each test started from 0 slots in use and opened the camera once. The drops were made by disconnecting the PC from the network.

| Test | Time without frames | Slots in use afterwards |
|---|---|---|
| Network drop, ffmpeg gives up after 15 seconds | ffmpeg ended | **1, leaked** |
| Power cycle after that leak | | 0, cleared |
| Network drop, ffmpeg waits 5 minutes | 1 minute 44 seconds | 0 after a normal close |
| Longer network drop, ffmpeg waits 15 minutes | 8 minutes 39 seconds | 0 after a normal close |
| ffmpeg ended by force, without a network drop | ffmpeg ended | **1, leaked** |

## Answers

1. **Does a power cycle clear a slot leaked by a network drop?** Yes.
2. **Does the slot ever clear by itself?** Not within 21 hours 35 minutes, when we stopped checking. The slot left by ending ffmpeg by force was in use in all 132 readings, one about every 10 minutes. The printer also printed in that time. Treat a stuck slot as stuck until a power cycle.
3. **Does a longer ffmpeg timeout let one viewer survive a two-minute drop and still release its slot?** Yes, both times. The printer kept sending, and the picture came back in the same session.
4. **Does the printer accept a TEARDOWN for the old session?** Not tested, because the longer timeout works.

## What this means for the camera

1. **Give ffmpeg a timeout of 15 minutes (900 seconds).** 15 seconds causes the leak. 5 minutes survived a drop of 1 minute 44 seconds, and 15 minutes survived one of 8 minutes 39 seconds. We didn't look for the shortest timeout that works, and tested no longer drop. ffmpeg can wait for up to three timeouts, so 45 minutes, if the pictures stop while it is still starting, even when asked to quit. It then still closes the stream properly. We saw this with ffmpeg 9.1, a fake camera and a timeout of 8 seconds.
2. **Tell viewers that the picture is waiting,** because ffmpeg says nothing during a drop.
3. **Restart ffmpeg when the printer has restarted.** Its old session is gone then, and it would wait for the whole timeout. A slot count of 0 while our stream is open shows this. This is a conclusion, not something we tested.
4. **Always close ffmpeg by asking it to quit.** Ending it by force leaks a slot. A crash of ffmpeg or of ResinHelm should do the same, but we didn't test one.
5. **Compare the printer's count with our own.** Some leaks can't be prevented: a crash, a power cut to the server, a drop longer than the timeout, or stopping ResinHelm during a drop. Show the user that a slot is stuck and that a power cycle clears it.

## Limits

One printer, one firmware version, and one try for each row. The printer was idle, except during the long wait in answer 2. That wait used a slot leaked by ending ffmpeg by force, not by a network drop.