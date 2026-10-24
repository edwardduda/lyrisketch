# Homepage hero

A small replica of the editor that runs the app's own workflow on two drafts. Draft 1 (the scaffold) types in, Analyze runs, per-word meter-fit underlines draw in, rhyme letter chips appear, and a simulated hover steps through the lines with the line inspector. Then the Draft 2 tab opens with a rewrite, Compare runs ("Compared 4 lines, average fit 87%."), the underlines re-shade by fit to the scaffold, and the compare panel shows the weakest line next to its scaffold line with the Fit-to-scaffold bars and notes. It switches back to Draft 1 and loops from the Analyze press without retyping.

- Components: `frontend/src/components/hero/` (`Hero.tsx` for the standalone section plus the shared `HeroCopy` and `Staves`, `LyricSheet.tsx` for the editor card and inspector).
- Where it runs: the sign-in screen is the landing page. `auth/AuthScreen.tsx` puts `HeroCopy` and `LyricSheet` in its left panel next to the form. "Start writing" switches the form to account creation and "I already have an account" back to sign in; both move focus to the form, which also scrolls it into view on phones. The actions are hidden during password recovery.
- Demo: `npm --prefix frontend run dev`, then open http://localhost:5173/hero-demo.html. The bar at the bottom toggles light/dark and reduced motion, and has a scrubber with a tick at each layer. The timeline is also on `window.heroTl` (for example `heroTl.pause().seek('compare')`). The demo is dev only and is not part of the production build.
- Look: it uses the app's tokens from `themes.css` and the same treatments as the editor (`.seg` underlines, `.seg.rhyme-end` chips, `.lyric-line.inspected`, the Tools panel inspector), plus the shared helpers `gray`, `band`, `groupHue` and `RHYME_LABELS` from `lib/format.ts`. Theme changes in the app carry over.

## Editing the verse

Everything comes from `VERSE` in `verse.ts`. The values are a snapshot of the real analyzer, so the easiest way to change the verse is to paste it into the app, run Tools > Analyze > Whole song, and copy what Tools > Inspect shows for each line:

```ts
{
  text: 'Woke up to a different sky',
  fits: [1, 1, 0, 1, 0.67, 0],       // one per word: underline shade, and good/fair/poor on hover
  syllables: 8, range: [7, 8],       // "8 syllables (7–8)"
  meter: { name: 'trochaic', feet: 4, fit: 0.625 },
  pattern: '/ x x x / x x /',        // / stressed, \ secondary, x unstressed
  rhyme: { group: 'A', type: null }, // null type = anchor rhyme; rhyme: null = unrhymed line
}
```

A word's fit is the mean of its syllables' meter scores (`meter_scores` in the analysis response). `REWRITE` is Draft 2. Make a second draft in the app with Draft 1 as its scaffold, run Tools > Compare > Whole song, and copy each line's per-word scores (`comparison.word_scores` in the analysis response) into `fits` and its overall score into `fit`. `focus` picks the line the compare panel shows; copy its Fit-to-scaffold scores and the notes you want from the Compare tool. The status message's average is computed from the `fit` values. Pass `rewrite={null}` to leave out the compare beats.

`npm --prefix frontend test` checks that there is one fit per word, that the pattern has one mark per syllable, and that every rhyme letter has a partner line.

To see the real analysis locally, start the `qa` preview (`npm --prefix frontend run test:critique:browser`), open http://127.0.0.1:5174/e2e/critique.html, paste the verse into the editor, and analyze it.

## Retiming

`TIMING` at the top of `timeline.ts` holds each layer's start and end in seconds. Each layer is a label on one GSAP timeline, and the items inside a layer are spread evenly across its window, so changing a window is enough. `inspect` is split equally between the lines; `switch`, `compare`, `fit` and `pair` are the Draft 2 beats. `fade` is the fade after `hold`, and `loopFrom` is where the loop restarts (the text is typed only on first load and on Replay). `typing` controls the keystroke rhythm: `jitter` is the random spread, `wordPause` and `linePause` stretch the gap before a new word or line, and `seed` picks a different but repeatable rhythm.

## Behavior

- Starts when the card is about a third in view, pauses off screen, on hover over the editor card, and while the card has keyboard focus. Pause and Replay sit in the card's top-left corner.
- Reduced motion shows the finished state (Draft 2 compared, its weakest line in the compare panel) with no animation or controls. This is also the CSS default, so nothing is hidden if JS fails.
- On narrow cards (phones) the compare panel drops the side-by-side table and keeps the fit bars and the main note, so the sign-in form is not pushed far down.
- The Analyze and Compare buttons swap their label for `ScansionLoader` while they run, as the tools do. Pass any element as `loader` to swap it.
