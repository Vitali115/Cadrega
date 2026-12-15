import type {
  ContextView,
  SavedEvent,
  Conversation,
  ModelSelection,
} from "@cadrega/contracts";

export function reduceContext(view: ContextView, e: SavedEvent): ContextView {
  if (e.seq <= view.seq) return view;
  let { sessions, activeTurn } = view;
  if (e.type === "turn.started")
    activeTurn = { ...e.turn, startSeq: e.seq, endSeq: null };
  else if (e.type === "turn.phase" && activeTurn?.id === e.turnId)
    activeTurn = { ...activeTurn, phase: e.phase, phaseSeq: e.seq };
  else if (e.type === "turn.completed" && activeTurn?.id === e.turnId)
    activeTurn = null;
  else if (e.type === "turn.native" && activeTurn?.id === e.turnId)
    activeTurn = {
      ...activeTurn,
      native: { ...activeTurn.native, ...e.native },
    };
  else if (e.type === "session.bound") {
    const old = sessions.find(
      (v) => v.session.bindingId === e.session.bindingId,
    );
    sessions = [
      { session: e.session, snapshot: old?.snapshot ?? null },
      ...sessions.filter(
        (v) =>
          v.session.providerInstanceId !== e.session.providerInstanceId ||
          v.session.workspace !== e.session.workspace,
      ),
    ].slice(0, 32);
    if (activeTurn && activeTurn.id === e.context?.turnId)
      activeTurn = {
        ...activeTurn,
        sessionBindingId: e.session.bindingId,
        sessionGeneration: e.session.generation,
        effectiveModel: e.session.model,
      };
  } else if (e.type === "context.updated" && e.context) {
    const identity = e.context;
    sessions = sessions.map((v) =>
      v.session.bindingId === identity.sessionBindingId &&
      v.session.generation === identity.sessionGeneration
        ? {
            ...v,
            snapshot: {
              ...e.observation,
              selectedModel: activeTurn?.selection.model ?? "",
              turnId: identity.turnId,
              runId: identity.runId,
              sessionBindingId: identity.sessionBindingId!,
              sessionGeneration: identity.sessionGeneration!,
              seq: e.seq,
            },
          }
        : v,
    );
  } else return view;
  return { sessions, activeTurn, seq: e.seq };
}

/** The draft belongs to the NEXT turn. An active turn owns the indicator. */
export function selectContext(
  view: ContextView,
  conversation: Conversation,
  selection: ModelSelection,
) {
  const active =
    view.activeTurn?.runId === conversation.runId ? view.activeTurn : null;
  const target = active?.selection ?? selection;
  const row = active?.sessionBindingId
    ? view.sessions.find(
        (v) =>
          v.session.bindingId === active.sessionBindingId &&
          v.session.generation === active.sessionGeneration,
      )
    : view.sessions.find(
        (v) =>
          v.session.provider === target.provider &&
          v.session.workspace === conversation.cwd &&
          v.session.providerInstanceId === `${target.provider}:default`,
      );
  const snapshot = row?.snapshot ?? null;
  // Claude's SDK catalog uses `default`; omitted model uses that same native
  // default. This equivalence does not resolve arbitrary aliases like `sonnet`.
  const modelKey = (model: string) =>
    target.provider === "claude" && model === "default" ? "" : model;
  const modelConfirmed =
    !!snapshot &&
    ((!!active && snapshot.turnId === active.id) ||
      (active?.effectiveModel
        ? snapshot.model === active.effectiveModel
        : (snapshot.model !== null && snapshot.model === target.model) ||
          modelKey(target.model) === modelKey(snapshot.selectedModel)));
  const invalidated = snapshot?.status === "invalidated";
  const usable = modelConfirmed && !invalidated ? snapshot : null;
  return {
    snapshot: usable,
    previous: snapshot,
    provider: target.provider,
    active,
    reason: invalidated
      ? "compacted"
      : snapshot && !modelConfirmed
        ? "model-changed"
        : usable
          ? "reported"
          : "unreported",
    historical: !!usable && (!active || usable.turnId !== active.id),
  };
}
