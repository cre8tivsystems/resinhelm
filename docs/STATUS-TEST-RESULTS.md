# Status milestone: test results

**Status: passed with one real printer. A second real printer is still needed.** Brief: [issue #13](https://github.com/cre8tivsystems/resinhelm/issues/13).

**Setup:** one Saturn 4 Ultra 16K with firmware V1.5.9, and one simulated printer in place of a second. ResinHelm ran on a Windows PC on the same network as the printer, on 2026-12-25. It used the product's own code and default settings, inside a small test program that added the simulated printer and a recorder.

| # | Test | Result |
|---|---|---|
| 1 | Two printers live for two hours, including one full print | **Pass, with one simulated.** 2 hours 1 minute without a crash. The print had 337 layers and took 55 minutes |
| 2 | Turn one printer off and on | **Pass, both ways.** Each came back by itself, and the other had no gap |
| 3 | Two-minute network drop | **Pass for the real printer.** It came back by itself, in the middle of the print. The simulated printer runs on the same PC, so the drop didn't reach it |
| 4 | A finished print is shown as complete | **Pass.** "Finishing or stopping" for 22 seconds, then "Complete" |
| 5 | Satellite open at the same time | **Pass.** Open for almost 7 minutes during the print. Both showed the printer and its progress normally |

## Findings

**The printer keeps reporting its last job.** The spike saw this while idle. It also happens while the printer receives a file and cleans its tank, and in the first message of a new print. ResinHelm showed the old print as the current one, at 337 of 337 layers. This is fixed.

**A print starts with one message that says "printing" and "idle" at once** (`CurrentStatus` 1, print status 0). It came three times in the recordings of the spike and this test, always first and never between layers. So ResinHelm can treat it as the start of a print without flickering later.

**The printer never sent more than one `CurrentStatus` code at a time.** The protocol allows several. If that ever happens, ResinHelm shows the print.

**Tank cleaning uses the code for an exposure test.** The printer sends `CurrentStatus` 3 for it, so the two can't be told apart. ResinHelm showed "Unknown state". It now shows "Tank cleaning or exposure test".

**A normal finish never sends "stopped".** The codes went from printing (1/7, "stopping") straight to complete (0/9). The state stayed "complete" for 42 minutes, then went to idle shortly before the printer was turned off.

**Losing a printer is noticed after 25 to 30 seconds.** In the network drop, no updates arrived for 175 seconds. In the power cycle it was 75 seconds. A lost connection can go unnoticed for up to 45 seconds, because a quiet printer sends a status only every 10 seconds and one may get lost. The page always shows when the last update came. After the restart the printer reported its self-check for 21 seconds, then idle.

**The release film count went up by 337 during a print of 337 layers.** So it seems to count layers.

**The printer's time estimate was about a quarter too high all the way through.** It said 64 minutes when 52 were left, and 17 when 14 were left.

## Not tested

- **Two real printers at once,** and a network drop that reaches both. This is why the issue stays open.
- **Preheating.** The vat was already at 33 °C, above its target of 30 °C.
- **The last two fixes on the real printer.** The new state for tank cleaning, and hiding the old job at the start of a print, were made from what the test showed. They are covered by automated tests only.
- **ChituManager.** Only Satellite was used.
- **A print that is stopped by hand, and a real exposure test.**