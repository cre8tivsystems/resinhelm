# ResinHelm

Requirements: `docs/PRD.md`. Hardware findings: `docs/SPIKE-001-RESULTS.md`. Setup, layout and commands: `CONTRIBUTING.md`.

## Workflow

- Build the Status milestone (issue #3) in order, #8 to #13, one issue at a time.
- For each issue: create a branch, open a pull request that closes it, and show that every "Done when" item is met. Then stop and wait for the user to merge.
- If something in an issue looks wrong or too big, tell the user instead of working around it.
- Propose new libraries and wait for the user's OK before installing them.
- Check a library's current documentation before using it.
- Run `npm run check` before opening or updating a pull request.

## Printers

- Send printers only status (0) and attributes (1). No control or file commands.
- For the camera work (#14 and #4), you may also open the camera stream. UDP only: a TCP request leaves a camera slot stuck.
- Use the simulated printer for development. Ask the user before connecting to a real one.

## Public repository

- Keep IP addresses, printer IDs, print file names and raw logs out of code, commits, issues and pull requests.
- Don't copy code from GPL, AGPL or unlicensed projects, including ChitUI.
