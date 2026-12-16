import { visibleGoal } from "./Goal";
import { t } from "./i18n";
import {
  Component,
  createContext,
  useContext,
  useLayoutEffect,
  useReducer,
  useRef,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import type { Asked, Conversation, PullRequest, SidebarState } from "@cadrega/contracts";
import { ActivityClock } from "./activityClock";
import { ProviderMark } from "./ModelPicker";
import { MarqueeText } from "./MarqueeText";
import { RowFrame, RowMenuButton, type RowHost } from "./SidebarChatRow";
import { EndGoal, EndLater, EndOrchestra, EndPullRequest, PROJECT_SHARE, RowEnd, fitGiveWay, refitRow, useFit, type LaterMark } from "./SidebarEnd";
import { CHEVRON_INK, SideIcon } from "./sidebarIcons";
import { drawnTops, moveRows, cardIn, reducedMotion, EASE, T, type MotionMode } from "./sidebarMotion";
import { SidebarRows } from "./SidebarRows";
import type { SidebarStore } from "./sidebarState";
import { ACTIVITY_GIVE_WAY, PROVIDER_LABELS, activityEnds, activityTime, laterTime, type LaterRow, type OrchestraIndicator, type SidebarGroup, type SidebarStatus } from "./sidebarView";
import { basename } from "./ui";

/** Every row of Activity: a row (37) and the second line's leading (19), the 1px after it. */
export const ACTIVITY_ROW = 56;
const ROW_GAP = 1;
/** A group shows this many rows, and as many more each time «Show more» is pressed. */
export const PAGE = 5;

/** What a row's state column leads with (Sidebar.tsx `Status`), drawn by `glyph`. */
export interface Mark {
  key: string;
  label: string;
  glyph: ReactNode;
}

/** Shared by Activity's rows: its clock, and the marks each row last showed. */
interface ListLife {
  clock: ActivityClock;
  marks: Map<string, Mark | null>;
  /** When, in the change under way, a row's mark changes (ms): after the lift when reading moved it. */
  markDelay: number;
}
const Life = createContext<ListLife | null>(null);

/**
 * A time on the list's one clock: it asks the clock to wake it when its words change (`next`;
 * null, never), and only then, and fits its row again when its shape changes. Its figures are
 * tabular: its width changes only with its words or its number of figures («59m 59s» → «1h 00m
 * 00s», «just now» → «18m ago»). Returns the time's element.
 */
function useClockTime(next: number | null, words: string) {
  const life = useContext(Life)!;
  useSyncExternalStore(life.clock.subscribe, life.clock.snapshot);
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = el.current;
    if (node) life.clock.track(node, next ?? Infinity);
  }, [life.clock, next]);
  useLayoutEffect(() => {
    const node = el.current;
    return () => void (node && life.clock.untrack(node));
  }, [life.clock]);
  const shape = words.replace(/\d/g, "0");
  const shaped = useRef(shape);
  useLayoutEffect(() => {
    if (shaped.current === shape) return;
    shaped.current = shape;
    refitRow(el.current?.closest(".sb-chat") ?? null);
  }, [shape]);
  return el;
}

/**
 * A row's time in its group's words, from the shared logic (`activityTime`); it asks the list's
 * one clock to wake it when its words change, and only then.
 */
function ActivityTime({ c, status, asked }: { c: Conversation; status: SidebarStatus; asked: Asked | undefined }) {
  const time = activityTime(c, status, asked, Date.now());
  const el = useClockTime(time.next, `${time.text}|${time.short}`);
  // Both forms are laid out; the sheet shows the short one at the last step of giving way
  // ("time-words"), so the fit measures the form that step draws. The whole phrase stays read aloud.
  return (
    <span ref={el} className={`sb-act-time ${time.amber ? "is-amber" : ""}`} data-sign="time">
      <span className="sb-act-time-full">{time.text}</span>
      {time.short !== time.text && (
        <span className="sb-act-time-short" aria-hidden="true">
          {time.short}
        </span>
      )}
    </span>
  );
}

/**
 * A row's time in the third view, from the shared logic (`laterTime`): «saved 5d», «tomorrow
 * 9:00», amber «now» then «12m ago»; a row taken while in front says what it said then and no
 * longer wakes the clock.
 */
export function LaterTime({ row }: { row: LaterRow }) {
  const time = laterTime(row.later, Date.now(), row.taken);
  const el = useClockTime(time.next, time.text);
  return (
    <span ref={el} className={`sb-act-time ${time.amber ? "is-amber" : ""}`} data-sign="time">
      <span className="sb-act-time-full">{time.text}</span>
    </span>
  );
}

/**
 * The state column's upper place: the mark, born where it lives when it changes (scale and
 * fade), leaving with a fade when it goes, never when a row is merely seen again (remounted by
 * a group change or the virtualizer). Each motion keeps the delay of the update that began it
 * (`markDelay`) until it ends, whatever renders the row again meanwhile.
 */
function ActivityMark({ id, mark }: { id: string; mark: Mark | null }) {
  const life = useContext(Life)!;
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const motion = useRef<{ kind: "born" | "leaving"; mark: Mark; delay: number } | null>(null);
  const before = life.marks.get(id);
  if (mark && motion.current?.kind === "leaving") motion.current = null;
  if (mark && before !== undefined && before?.key !== mark.key && motion.current?.mark.key !== mark.key)
    motion.current = { kind: "born", mark, delay: life.markDelay };
  else if (!mark && before && motion.current?.kind !== "leaving") motion.current = { kind: "leaving", mark: before, delay: life.markDelay };
  const now = motion.current;
  useLayoutEffect(() => {
    if (motion.current?.kind !== "leaving") life.marks.set(id, mark);
  });
  const ended = () => {
    if (motion.current?.kind === "leaving") life.marks.set(id, null);
    motion.current = null;
    redraw();
  };
  const style = now ? ({ "--sb-mark-delay": `${now.delay}ms` } as CSSProperties) : undefined;
  if (now?.kind === "leaving")
    return (
      <span className="sb-leading sb-status-lead">
        <span className="sb-mark is-leaving" style={style} onAnimationEnd={ended}>
          {now.mark.glyph}
        </span>
      </span>
    );
  const born = now?.kind === "born" && !!mark && now.mark.key === mark.key;
  return (
    <span className="sb-leading sb-status-lead" title={mark?.label}>
      {mark && (
        <span key={mark.key} className={`sb-mark ${born ? "is-born" : ""}`} style={born ? style : undefined} onAnimationEnd={born ? ended : undefined}>
          {mark.glyph}
        </span>
      )}
    </span>
  );
}

/**
 * A row of Activity, one anatomy in every group: 56 tall, two lines. The first: the state's
 * square (only when there is a state), the title, pin · archive under the pointer. The second,
 * on the titles' column: the project's name, the time in its group's words, and at its end the
 * pull request. The provider's mark stands under the square, beside the project's name. The open
 * chat is the list's only card (sidebar.css).
 */
export function ActivityRow({
  c,
  status,
  mark,
  asked,
  pr,
  orchestra,
  later,
  line,
  host,
}: {
  c: Conversation;
  status: SidebarStatus;
  mark: Mark | null;
  asked: Asked | undefined;
  pr: PullRequest | undefined;
  orchestra: OrchestraIndicator | undefined;
  /** Saved «Per dopo», and whether its reminder has come. */
  later?: LaterMark | undefined;
  /**
   * The second line's words and time in the third view: the person's note (or the project's
   * name) and `LaterTime`. Absent: the project's name and the time in its group's words.
   */
  line?: { note?: string; time: ReactNode } | undefined;
  host: RowHost;
}) {
  const goal = visibleGoal(c.goal);
  // The second line's end in the shared order: the bookmark, the pull request, then Orchestra, always last.
  const second = activityEnds({ goal: !!goal, later: !!later, pullRequest: !!pr, computer: false, orchestra: !!orchestra }, false).second;
  const row = useRef<HTMLDivElement>(null);
  const project = line?.note ?? (c.projectless ? "Chat" : basename(c.cwd));
  const provider = c.runningProvider ?? c.provider;
  useFit(
    row,
    () => {
      const two = row.current?.querySelector<HTMLElement>(".sb-act-two"),
        name = two?.querySelector<HTMLElement>(".sb-act-project");
      if (two && name)
        fitGiveWay(two, ACTIVITY_GIVE_WAY, () => name.scrollWidth > name.clientWidth + 0.5 && name.clientWidth < two.clientWidth * PROJECT_SHARE - 0.5);
    },
    `${project}|${later ?? ""}|${pr?.number ?? ""}|${orchestra?.number ?? ""}|${!!goal}|${status}`,
  );
  return (
    <RowFrame
      c={c}
      host={host}
      className="sb-act-row"
      level="activity"
      rowRef={row}
      flip
      button={
        <>
          <ActivityMark id={c.id} mark={mark} />
          <MarqueeText className="sb-title" text={c.title} />
        </>
      }
    >
      <RowEnd level="activity" actions={<RowMenuButton c={c} host={host} />} />
      <span className="sb-act-provider" role="img" aria-label={PROVIDER_LABELS[provider]} title={PROVIDER_LABELS[provider]}>
        <ProviderMark provider={provider} />
      </span>
      <span className="sb-act-two">
        {/* The person's own words may run right to left: their ellipsis falls on their end. */}
        <span className={`sb-act-project ${line?.note ? "is-note" : ""}`} data-sign="project" dir={line?.note ? "auto" : undefined}>
          {project}
        </span>
        {line ? line.time : <ActivityTime c={c} status={status} asked={asked} />}
        <span className="sb-act-grow" />
        {second.map((sign) =>
          sign === "later" ? <EndLater key={sign} mark={later!} /> : sign === "pull-request" ? <EndPullRequest key={sign} pr={pr!} /> : sign === "goal" ? <EndGoal key={sign} goal={goal!} /> : <EndOrchestra key={sign} o={orchestra!} />,
        )}
      </span>
    </RowFrame>
  );
}

export interface ActivityProps {
  groups: SidebarGroup[];
  state: SidebarState;
  store: SidebarStore;
  host: RowHost;
  hasActive: boolean;
  asked: ReadonlyMap<string, Asked>;
  pullRequest: (id: string) => PullRequest | undefined;
  /** The chats each chat started, by its id (`sidebarOrchestras`). */
  orchestras: ReadonlyMap<string, OrchestraIndicator>;
  /** What a row's square shows, from the chat's own state. */
  markOf: (c: Conversation) => Mark | null;
  /** Where a chat stands (`sidebarStatus`): its group in Activity, the words of its time everywhere. */
  statusOf: (c: Conversation) => SidebarStatus;
  pages: Record<string, number>;
  setPage: (id: string, page: number) => void;
  showAll: boolean;
  scrollElement: RefObject<HTMLDivElement | null>;
  /** The list the groups are laid in: where the rows are measured from. */
  root: RefObject<HTMLDivElement | null>;
  /** A row of its own for each chat (the third view's); else Activity's row. */
  row?: (c: Conversation) => ReactNode;
  /** A chat saved «Per dopo»: its bookmark on Activity's row. */
  laterOf?: (id: string) => LaterMark | undefined;
}

/**
 * Activity: the table where the deck's cards are moved. Its four groups (Richiede input, In
 * corso, Completate, Inattivo), each ordered by the shared logic; the other groupings (Data,
 * Provider, Nessuno) are drawn by it too, with the same rows. A chat that changes group is
 * lifted, travels to its place while the rows round it open, and is put down; the counts change
 * when it lands. Every change starts from where the rows are drawn (read just before React
 * writes the new list: `getSnapshotBeforeUpdate`), cancels the one running, and animates only
 * transforms: the list is laid out once.
 */
export class ActivityList extends Component<ActivityProps, { counts: Record<string, number> }> {
  private life: ListLife = { clock: new ActivityClock(), marks: new Map(), markDelay: 0 };
  private groupOf = new Map<string, string>();
  /** The rows' order as last laid out: a change that moves none animates nothing. */
  private order = "";
  /** In the update being drawn, read chats leave Completate for the rest (render sets it). */
  private resting = false;
  /** The rows whose ground changes with the open chat, held still by `getSnapshotBeforeUpdate`. */
  private still: HTMLElement[] = [];
  private land: ReturnType<typeof setTimeout> | null = null;
  /** The groups as last laid out, and their order. */
  private lastGroups: SidebarGroup[] = [];
  private drawnOrder: string[] = [];
  /**
   * Groups emptied by a change (Gruppi vuoti off), still drawn while they go: the header stays
   * while the row is lifted, then fades and its room closes in the window the rows round it open
   * and close (`T.travel`, on the curve), and it is gone by the landing, never after.
   */
  private leaving = new Map<string, SidebarGroup>();
  private leavingMotion = new Map<string, Animation>();
  /** How each going group was drawn just before React wrote the list (height, opacity, margins). */
  private drawnGroups = new Map<string, Keyframe>();
  state = { counts: countsOf(this.props.groups) };

  componentDidMount() {
    this.life.clock.attach(this.props.scrollElement.current);
    this.remember();
  }
  componentWillUnmount() {
    this.life.clock.dispose();
    if (this.land) clearTimeout(this.land);
    this.leavingMotion.forEach((a) => a.cancel());
  }

  getSnapshotBeforeUpdate(prev: ActivityProps) {
    const root = this.props.root.current;
    this.drawnGroups.clear();
    if (root)
      for (const id of this.leavingMotion.keys()) {
        const el = root.querySelector<HTMLElement>(`[data-group="${CSS.escape(id)}"]`);
        if (!el) continue;
        const cs = getComputedStyle(el);
        this.drawnGroups.set(id, { height: `${el.getBoundingClientRect().height}px`, opacity: cs.opacity, marginTop: cs.marginTop, marginBottom: cs.marginBottom });
      }
    // The card follows the open chat at once: the old card loses its ground with no transition,
    // the new one has only its own `cardIn` (the rows' hover keeps its 0.15 s).
    if (root && prev.host.selected !== this.props.host.selected)
      this.still = [prev.host.selected, this.props.host.selected].flatMap((id) => {
        const el = root.querySelector<HTMLElement>(`[data-flip="${CSS.escape(id)}"]`);
        if (el) el.style.transition = "none";
        return el ? [el] : [];
      });
    return root ? drawnTops(root) : null;
  }

  componentDidUpdate(prev: ActivityProps, _: unknown, before: Map<string, number> | null) {
    const root = this.props.root.current;
    const counts = countsOf(this.props.groups);
    const moved = new Set<string>();
    for (const g of this.props.groups) for (const c of g.chats) if (this.groupOf.has(c.id) && this.groupOf.get(c.id) !== g.id) moved.add(c.id);
    const order = this.order;
    this.remember();
    const mode = this.mode();
    if (root && before && this.order !== order) {
      // A change of state shows in the row first; a move caused by reading starts at once.
      const delay = mode === "full" && !this.resting ? T.slot : 0;
      const lands = moveRows(root, before, moved, delay, mode);
      if (moved.size && lands) this.countsAt(lands);
    }
    if (root) this.moveGroups(root, mode);
    if (prev.host.selected !== this.props.host.selected) {
      cardIn(root?.querySelector<HTMLElement>(`[data-flip="${CSS.escape(this.props.host.selected)}"]`) ?? null, mode);
      // Drawn once without the transition, the rows get it back for the pointer.
      for (const el of this.still) void getComputedStyle(el).backgroundColor;
      for (const el of this.still) el.style.removeProperty("transition");
      this.still = [];
    }
    if (!this.land && !sameCounts(counts, this.state.counts)) this.setState({ counts });
  }

  /** The counts change when the cards land, or at once if a newer move takes over. */
  private countsAt(ms: number) {
    if (this.land) clearTimeout(this.land);
    this.land = setTimeout(() => {
      this.land = null;
      this.setState({ counts: countsOf(this.props.groups) });
    }, ms);
  }

  /**
   * Starts the going of the groups that have just emptied; a group a chat entered again while it
   * went turns back from where it is drawn.
   */
  private moveGroups(root: HTMLElement, mode: MotionMode) {
    const gap = parseFloat(getComputedStyle(root).rowGap) || 0;
    for (const [id, drawn] of this.drawnGroups) {
      if (this.leaving.has(id)) continue;
      this.leavingMotion.get(id)?.cancel();
      this.leavingMotion.delete(id);
      const el = root.querySelector<HTMLElement>(`[data-group="${CSS.escape(id)}"]`);
      if (!el) continue;
      const height = `${el.getBoundingClientRect().height}px`;
      el.animate([drawn, { height, opacity: 1, marginTop: "0px", marginBottom: "0px" }], { duration: T.travel, easing: EASE }).finished.then(() => el.style.removeProperty("overflow"), () => {});
    }
    if (mode !== "full") return;
    for (const id of this.leaving.keys()) {
      if (this.leavingMotion.has(id)) continue;
      const el = root.querySelector<HTMLElement>(`[data-group="${CSS.escape(id)}"]`);
      if (!el) continue;
      // The flex gap it sits beside closes with it, so taking it away moves nothing.
      const side = el.nextElementSibling ? "marginBottom" : el.previousElementSibling ? "marginTop" : null;
      el.style.overflow = "hidden";
      const from: Keyframe = { height: `${el.getBoundingClientRect().height}px`, opacity: 1 },
        to: Keyframe = { height: "0px", opacity: 0 };
      if (side) (from[side] = "0px"), (to[side] = `${-gap}px`);
      const go = el.animate([from, to], { duration: T.travel, delay: (this.resting ? 0 : T.slot) + T.lift, easing: EASE, fill: "both" });
      this.leavingMotion.set(id, go);
      go.finished.then(
        () => {
          if (this.leavingMotion.get(id) !== go) return;
          this.leavingMotion.delete(id);
          this.leaving.delete(id);
          this.forceUpdate(() => go.cancel());
        },
        () => {},
      );
    }
  }

  /** The groups drawn: the model's, and the emptied ones while they go, each in its last place. */
  private drawn(): { group: SidebarGroup; going: boolean }[] {
    const present = new Set(this.props.groups.map((g) => g.id));
    for (const id of [...this.leaving.keys()]) if (present.has(id)) this.leaving.delete(id);
    // Reduced motion: the rows are where they go at once; an emptied header with them.
    if (this.mode() !== "full") this.leaving.clear();
    else for (const g of this.lastGroups) if (!present.has(g.id) && !this.leaving.has(g.id)) this.leaving.set(g.id, { ...g, chats: [] });
    const order = [...this.drawnOrder, ...this.props.groups.map((g) => g.id).filter((id) => !this.drawnOrder.includes(id))];
    const rank = (id: string) => {
      const at = order.indexOf(id);
      return at < 0 ? order.length : at;
    };
    return [...this.props.groups.map((group) => ({ group, going: false })), ...[...this.leaving.values()].map((group) => ({ group, going: true }))].sort((a, b) => rank(a.group.id) - rank(b.group.id));
  }

  private remember() {
    this.lastGroups = this.props.groups;
    this.groupOf.clear();
    for (const g of this.props.groups) for (const c of g.chats) this.groupOf.set(c.id, g.id);
    this.order = this.props.groups.map((g) => `${g.id}:${g.chats.map((c) => c.id).join(",")}`).join("|");
  }

  private mode(): MotionMode {
    return reducedMotion() ? "quiet" : "full";
  }

  /** Whether, from the list last laid out to this one, read chats leave Completate for Inattivo:
   * the rest after reading, whose marks change after the lift and whose move starts at once. */
  private leavingForRest() {
    for (const g of this.props.groups) {
      if (g.id !== "status:inactive") continue;
      for (const c of g.chats) if (this.groupOf.get(c.id) === "status:done") return true;
    }
    return false;
  }

  render() {
    const { state, store, host, hasActive, asked, pullRequest, orchestras, markOf, statusOf, pages, setPage, showAll, scrollElement, row, laterOf } = this.props;
    // Known in this render, so the marks it draws leave after the lift.
    this.resting = this.leavingForRest();
    const drawn = this.drawn();
    this.drawnOrder = drawn.map((d) => d.group.id);
    this.life.markDelay = this.resting && this.mode() === "full" ? T.lift + T.gap : 0;
    const collapsed = new Set(state.collapsedGroups);
    return (
      <Life.Provider value={this.life}>
        {drawn.map(({ group, going }) => {
            const open = !collapsed.has(group.id);
            const page = pages[group.id] ?? 0,
              limit = showAll ? Infinity : PAGE + page * PAGE;
            const shown = group.chats.filter((c, i) => i < limit || c.id === host.selected);
            const count = this.state.counts[group.id] ?? group.chats.length;
            return (
              <div
                key={group.id}
                data-group={group.id}
                data-going={going || undefined}
                inert={going || undefined}
                aria-hidden={going || undefined}
                className={`sb-project sb-chat-group sb-act-group ${hasActive && group.id === "status:inactive" && !open ? "is-docked" : ""}`}
              >
                <div className="sb-project-header">
                  <button type="button" className="sb-act-head" aria-expanded={open} onClick={() => store.toggleGroup(group.id)}>
                    <span className="sb-act-chev" aria-hidden="true">
                      <SideIcon name="chevronRight" ink={CHEVRON_INK} />
                    </span>
                    <span className="sb-act-head-label">{group.label}</span>
                    <span className="sb-act-head-n" aria-hidden={open || undefined}>
                      {count}
                    </span>
                  </button>
                </div>
                <div className={`sb-disclosure ${open ? "is-open" : ""}`} inert={!open}>
                  <div className="sb-disclosure-inner">
                    <div className="sb-list sb-disclosure-content">
                      <SidebarRows
                        items={shown}
                        keyOf={(c) => c.id}
                        sizeOf={() => ACTIVITY_ROW + ROW_GAP}
                        holdsSelected={(c) => c.id === host.selected}
                        scrollElement={scrollElement}
                        renderItem={(c) =>
                          row ? row(c) : <ActivityRow key={c.id} c={c} status={statusOf(c)} mark={markOf(c)} asked={asked.get(c.id)} pr={pullRequest(c.id)} orchestra={orchestras.get(c.id)} later={laterOf?.(c.id)} host={host} />
                        }
                      />
                      {!showAll && (group.chats.length > limit || page > 0) && (
                        <div className="sb-more">
                          {group.chats.length > limit && (
                            <button type="button" className="sb-more-button is-wide" onClick={() => setPage(group.id, page + 1)}>
                              <span>{t("sidebar.navigation.showMore")}</span>
                              <span className="sb-more-n">{group.chats.length - shown.length}</span>
                            </button>
                          )}
                          {page > 0 && (
                            <button type="button" className={`sb-more-button ${group.chats.length > limit ? "" : "is-wide"}`} onClick={() => setPage(group.id, page - 1)}>
                              {t("sidebar.navigation.showLess")}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
      </Life.Provider>
    );
  }
}

const countsOf = (groups: SidebarGroup[]) => Object.fromEntries(groups.map((g) => [g.id, g.chats.length]));
const sameCounts = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
