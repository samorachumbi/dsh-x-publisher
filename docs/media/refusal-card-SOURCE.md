# Where every line in `xpublisher-dark-0ms.png` came from

The capture proves **layout**: that the card rendered at 1080×1350 in dark mode, and that nothing was clipped.
It does **not** prove the text is true — that is this file's job, and it is checkable by re-running four commands.

Rendered 2026-12-04T14:05Z by `Video_Image_Voice/scripts/capture.mjs` from
`publish/x-publisher-card.html`. sha256 `6fd24a07b3ca19620ebc718a45a9d33ed8e1e0adf3ef08565ef9e0fd84ebba8f`.

| line on the card | command | raw output |
|---|---|---|
| title, `v0.1.1`, `MIT` | `grep version package.json` · `LICENSE` | `0.1.1` · MIT |
| `x_publish({ text: "shipping without asking" })` → `refused …` | calling the installed `x_publish` **without** `confirm` | `x_publish refused: pass confirm: true. A public post is a write you cannot take back, so this plugin will not publish on an implied yes.` |
| `x_whoami()` → `{"ok":true,"username":"samorachumbi",…}` | live call with the real credential | `{"ok":true,"id":"3254697916","username":"samorachumbi","name":"Samora Chumbi"}` |
| `npm test` → `24 tests · 24 pass · 0 fail` | `npm test` in `~/projects/dsh-x-publisher` | `ℹ tests 24` / `ℹ pass 24` / `ℹ fail 0` |
| `verify-install.mjs` → `plugin: dsh-x-publisher / inject: tools / tools: 7 / PASS …` | `node ~/.dsh/profiles/web/node_modules/dsh-x-publisher/scripts/verify-install.mjs` | verbatim, three header lines, two tool lines, then `PASS: every expected tool registered through the real defineTool contract.` |

**Two refusals, not one.** In a live DSH session the first line of defence is the harness's own schema validation:
calling `x_publish` with no `confirm` at all fails with `invalid arguments: missing required property "confirm"`
before the plugin's code runs. The card shows the plugin's own guard, which is what fires when `confirm` is present
but false (or when the tool is called programmatically). Both refuse; neither publishes. Verified in the live session
on 2026-12-04 against `dsh-x-publisher` 0.1.1.

Two deliberate edits, both disclosed:

- The `x_whoami` line is shown with the `id` field omitted. Nothing else is changed.
- The tool list under `verify-install.mjs` shows **two** of the seven registered tools (spacing), which is why
  the card says `tools: 7` above them. The full list is in the terminal, not the picture.

The regex line under `npm test` (`/\b(price|…|usd|\$)\b/i  — \b cannot sit beside $`) is a description of the
defect the suite reproduces, not command output. It is the reason the card exists.

**Re-run any of the four claims in under a minute** — that is the whole point of publishing it.
