# 001 — Stop the sheet backdrop (and sheet) re-appearing right after it closes

- **Status**: TODO
- **Commit**: 7575dd8
- **Severity**: HIGH
- **Category**: Interruptibility / state handoff (exit animation undone by cleanup)
- **Estimated scope**: 1 file, 1 line removed + 1 comment added

## Problem

Opening a book card shows `#sheet` (a `<dialog>`) with a dimmed, blurred `::backdrop`.
Closing it adds the class `closing`, which fades the backdrop to `opacity: 0` over 200ms
and moves the sheet away. Both look right. About 220ms later the JS finishes the close by
calling `dialog.close()` and then **removes the `closing` class in the same task**.

That removal is the bug. `.sheet` and `.sheet::backdrop` both use
`overlay … allow-discrete, display … allow-discrete`, which keeps a closed dialog in the
top layer and on screen for the length of its transition. Once `closing` is gone, the
non-closing values (backdrop `opacity: 1`, sheet `translateY(0)` / `scale(1)` / `opacity: 1`)
apply again, so the browser transitions **back to them while the dialog is still being
kept alive**. The fully faded-out dim layer fades back in (0 → 1 over 300ms) and the sheet
slides or scales back in, for about 340ms, then `display: none` finally lands and everything
vanishes. That is the "blink in" on deselect: a harsh second flash of the blurred dark
backdrop after the close already finished.

Measured in Chromium with the repo's own `style.css` and the same open/close logic
(backdrop opacity sampled every animation frame after `close()` is requested):

```
phone:   t=0ms 1.00 → t=227ms 0.00 (faded out) → t=277ms 0.22 → t=377ms 0.80 → t=427ms 0.92 → t=477ms gone
desktop: t=0ms 1.00 → t=224ms 0.00 (faded out) → t=271ms 0.11 → t=356ms 0.67 → t=409ms gone
```

The sheet shows the same ghost: on phones its `translateY` goes 126px → 0 in that window.

```js
// app.js:689-701 — current
    close() {
      if (!dialog.open || dialog.classList.contains("closing")) return;
      if (canClose && !canClose()) return; // asked first: unsaved changes
      onClosing?.();
      dialog.classList.add("closing");
      dialog.style.removeProperty("transform");
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        dialog.close();
        dialog.classList.remove("closing");   // <-- undoes the exit; backdrop + sheet transition back in
        onClosed?.();
      }, reduceMotion.matches ? 0 : 220);
    },
```

```css
/* style.css:881-890 — current (correct, leave as is) */
.sheet.closing { transform: translateY(100%); transition-duration: 220ms; transition-timing-function: var(--ease-out); }
.sheet.dragging { transition: none; }
.sheet::backdrop {
  background: rgba(30, 22, 15, 0.3); opacity: 1;
  …
  transition: opacity 300ms ease, overlay 300ms allow-discrete, display 300ms allow-discrete;
  @starting-style { opacity: 0; }
}
.sheet.closing::backdrop { opacity: 0; transition-duration: 200ms; }
```

`bottomSheet()` is shared by every sheet (book details, Top 3, organiser results, stats,
club settings), so all of them have the bug. The `.confirm` dialog does not: it styles the
exit with `:not([open])`, so there is no class to remove.

## Target

Leave `closing` on the dialog after `dialog.close()`. The dialog is already removed from
view by then, and the end state (backdrop 0, sheet off-screen / transparent) is the same as
the exit state, so nothing transitions while the closed dialog is held for the
`allow-discrete` window. `show()` already starts with `dialog.classList.remove("closing")`
(app.js:685), so the next open resets the class before `showModal()` and the
`@starting-style` entrance plays exactly as today.

```js
// target
      closeTimer = setTimeout(() => {
        dialog.close();
        // Keep `closing` on until the next show(): removing it here makes the
        // backdrop and sheet transition back in while the closed dialog is still
        // held in the top layer (overlay/display allow-discrete).
        onClosed?.();
      }, reduceMotion.matches ? 0 : 220);
```

No CSS change. Durations and curves stay as they are (backdrop in 300ms `ease`, out 200ms
`ease`; sheet in 340ms `cubic-bezier(0.32, 0.72, 0, 1)`, out 220ms `var(--ease-out)`).
Opening slower than closing is intentional (the system's response snaps), so do not
"fix" that asymmetry.

## Repo conventions to follow

- Exit states for top-layer dialogs are CSS-driven; `.confirm:not([open])` (style.css:835) is the exemplar for "exit state stays in force after close".
- `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` already exists at style.css:29. Do not add tokens.

## Steps

1. In `app.js`, inside `bottomSheet()` → `close()` → the `setTimeout` callback (about line 696-700), delete the line `dialog.classList.remove("closing");` and put the comment shown under "Target" in its place. Keep `dialog.close();` and `onClosed?.();` and the `reduceMotion.matches ? 0 : 220` delay unchanged.
2. Check nothing reads `.closing` on a closed dialog and expects it to be gone. The existing readers are `app.js:690`, `974`, `986`, `1088`, `735`. Each one guards on `dialog.open` / `sheet.open` first or only matters while open, so no change is needed. If you find one that does not, STOP and report.
3. Do not touch `show()`. It must keep `dialog.classList.remove("closing")` as its first action.

## Boundaries

- Do NOT edit `style.css`.
- Do NOT change durations, easings, or the 220ms close timer.
- Do NOT touch `.confirm`, the join/force-pin/member dialogs, or the sheet-flip / browse animations.
- Do NOT add dependencies.
- If the code at `app.js:689-701` no longer matches the excerpt above, STOP and report instead of improvising.

## Verification

- **Mechanical**: `node --check app.js` (the app is plain ES modules, there is no build). Expected: no output. `git diff --stat` shows `app.js` only, 1 line removed and a few comment lines added.
- **Feel check**: serve the repo root (`python3 -m http.server`), sign in, then:
  - Open a book card on a phone-width viewport (<720px) and close it with the handle, a tap on the dim area, Escape and a swipe down. In every case the dim should fade out once and stay gone, with no second flash and no sheet sliding back up.
  - Repeat at ≥720px (centred panel): the panel fades and shrinks slightly once, the backdrop fades once, nothing comes back.
  - In DevTools → Animations, set playback to 10%, close the sheet and watch the ~3s: backdrop opacity must only go down, never up again after reaching 0.
  - Quickly open → close → open → close several times. The reopen should still slide / scale in cleanly and the backdrop should fade in once.
  - Open the Top 3 sheet, organiser results, stats and club settings the same way (they share `bottomSheet()`).
  - Toggle `prefers-reduced-motion: reduce` (Rendering panel): the sheet should still close instantly with no flash.
- **Done when**: sampling `getComputedStyle(sheet, '::backdrop').opacity` every frame after a close request only decreases to 0 and stays 0 until the dialog is hidden (the audit's Chromium reproduction with the fix applied: phone `0.93 → 0.42 → 0.13 → 0 … 0`, desktop `0.59 → 0.08 → 0 … 0`).
