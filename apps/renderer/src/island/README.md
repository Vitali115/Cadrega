# The island

A Dynamic-Island-style surface for Cadrega: a pill at the top centre of the
window that shows what needs the person's eye wherever they are in the app, and
opens into a card. In the app it is drawn in the Fumé look (`look="fume"`: the
dark sheet of the style in use) and fed by `notch/` (see there).

Measures, springs and colours come from the Figma file «iOS17 Dynamic Island
Components» (Ladislav Kubeš, Figma Community, CC BY 4.0); its one-to-one
reproduction and notes live outside the repository, in `.test-data/isola/`
(`design.html`, `design.md`).

## Use

```tsx
import { Island, IslandQueue, callActivity, noticeActivity, liveActivity } from "./island";

const queue = new IslandQueue();

// Anywhere in the app:
queue.push(noticeActivity({ topic: "billing-refused", provider: "Meta", title: "Meta refused the request", badge: "402" }));
queue.push(liveActivity("chat:42", { scope: "chat", title: "Isola", status: "working", startedAt: Date.now() }));
queue.push(callActivity("call", { phase: "live", title: "Isola", muted: false, speaker: true, talker: "voice", startedAt }));
queue.remove("chat:42");

// Where it lives (a positioned parent; the island sits at its top centre):
<Island queue={queue} orb={({ phase, levels }) => <VoiceOrb mini phase={phase} levels={levels} />} />;
```

## Pieces

| File | What |
| --- | --- |
| `types.ts` | The activity model: id, kind, priority, renderers per size, actions, life (persistent / ttl), alert, group. `PRIORITY`. |
| `queue.ts` | `IslandQueue`: push (upsert by id, replace by group), update, remove, dismiss, expiry (`nextExpiry` / `prune`), ranking, subscribe. No timers inside. |
| `machine.ts` | The pure state machine: hidden / minimal / compact / expanded; who opened it (person or alert); alerts in turn; hold under the pointer. `islandView` derives what to draw. |
| `spring.ts` | Exact damped springs and the file's presets (`SPRINGS.open`, `close`, `swap`, `settle`). |
| `motion.ts` | `SpringDriver`: named values on springs, written straight to styles, frames only while moving. |
| `Island.tsx` | The host: measures the content and springs width, height and radius toward it (critically damped: nothing bounces). A notification is one capsule, «Segno»: one layer in all its sizes, the mark at its left edge, the line opening out of it, the card under the line; a call keeps its own layers, which crossfade. What else waits is the line's «+N» (no second dot). Keys (Enter, Esc, ←/→, Delete), outside click, reduced motion. |
| `kinds/call.tsx` | The voice call: connecting → live (who speaks, muted, speaker) → ending → ended / failed; speaker, mute, open, end; the orb slot. |
| `kinds/notice.tsx` | Cadrega's notices: credits out / low, billing refused (402), login expired / renew, limits, Orchestra's (held, budget, a failure, finished), chat finished / failed. Drawn as «Segno» from the engine's presentation. |
| `kinds/live.tsx` | A chat or an Orchestra session at work: its live mark, step, lines changed, started chats, spend against budget. |
| `kinds/ask.tsx` | The agent needs you: a permission or a question in a chat not in front. «Consenti» by the pill's own rule (`pill/consent.ts`): in the card when the whole request is plainly shown there; on the capsule's line only beside the request drawn whole in that line (one line of 64 characters at most, in a column wide enough), otherwise «Apri». |
| `kinds/done.tsx` | A quiet confirmation (installed, saved, done) for what happened out of sight; the same words count up («Copiato ×3»). |
| `kinds/update.tsx` | A provider's command has a newer version: available → updating → updated (the way back said) / failed. «Aggiorna» only when the host gives `onUpdate`. |
| `kinds/later.tsx` | «Ricordamelo»: a chat saved «Per dopo» whose reminder has come (docs/sidebar.md «Per dopo»). One per chat (`later:<chat id>`), attention, persistent, no ×: it opens its card on arrival («Ricordamelo», the chat's title, the person's note; «Apri» · «Fra 1 ora» · «Fatto»), then rests as its pill with «Apri» until taken or put off. Every button stands for that chat's reminder at that time (`laterKey`). |
| `parts.tsx`, `icons.tsx` | Waveform, level orb, Orchestra's beating mark, run glyph, buttons (`IslandButton`: every press goes through `ctx.press`, armed where the engine asks); the island's own icons, now the call's and the live activity's only. |
| `segno/` | «Segno» (Proposta A), the look of every notification: `marks.tsx` (who speaks: a provider's logo in the current colour, Orchestra always its circle, Cadrega's marks; a badge only for × and ?; the time ring), `Segno.tsx` (the words, usage segments of five ticks, text actions, the card's information, a capsule on its own for pictures), `layer.tsx` (the four renderers each kind gives the island, drawn from `notch/model.ts`'s presentation), `words.ts`, `segno.css`. |
| `island.css` | Tokens (`--isl-*`) over the theme's `--font` and `--accent`; `data-look="figma"` swaps in the file's iOS colours. |

## Rules it follows

- **Priorities:** call 100 › blocking 80 (credits out, limit reached, billing
  refused, login expired, key invalid, a chat asking, the core gone) ›
  attention 60 (budget, a failure, a limit near, another model, a reminder) ›
  live 40 ›
  info 20 (finished, fork ready, updates) › quiet 10 (confirmations). Ties go
  to the newest.
- **Arrivals** (`alert`) either open the card (`mode: "open"`, what blocks the
  work: 4 s by default, 2.6 s each when others wait) or bring the pill to the
  front (`mode: "peek"`, everything else: 2.6 s, 1.1 s in a burst, at most
  three in a burst). At rest a peek always comes forward; a card opens by
  itself only over what ranks no higher, unless it blocks. A card the person
  opened is taken only by something blocking and as important. A call's card is
  never covered: over a call everything peeks, and news only waits in the dot.
  Under the pointer nothing moves; when it leaves, 1.2 s of grace.
- **Time** stands still under the pointer and while the window is out of sight
  (`hold`/`release`, `away`); what reports a failure stays until seen
  (`untilSeenMs`, `markSeen`).
- **Focus:** with `takesFocus={false}` (the app) no button is reached by Tab, a
  press acts and leaves the focus where it was, and Escape belongs to the page.
- **Shape:** `onShape` reports the island's outline (wide enough for the whole
  motion while it moves, exact when it lands), for a host that lets clicks
  through around it (the native shell's notch page).
- **Dismissal:** notices are dismissible (× on the card, Delete); a call and
  work in progress are not, until they are over; then they leave by
  themselves.
  A reminder («Ricordamelo») is not either: the person asked for it, so it
  goes when taken («Apri», «Fatto») or put off («Fra 1 ora»).
- **Motion:** the outline moves on critically damped springs (`criticallyDamped`,
  spring.ts: stiffness 500, no overshoot; closing `[1, 1174, 68.57]`); layers and
  words only fade (no blur); the mark pulses once, to 1.06 for 0.2 s, when what it
  shows changes in place. The Figma file's own springs (`SPRINGS.open`, `swap`),
  which overshoot, are kept by name and no longer used. With
  `prefers-reduced-motion` (or `reducedMotion`) sizes jump and content only
  fades; nothing loops.
