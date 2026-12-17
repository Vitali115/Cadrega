import { tPlural, useT } from "./i18n";
import { armAnchor, armControl } from "./surfaces/arming";
import { instanceId, modelMatches } from "@cadrega/contracts";
import { useEffect, useRef, useState } from "react";
import { Client } from "@cadrega/client";
import {
  answerValues,
  questionsAnswered,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENT_BYTES,
  type Approval,
  type Conversation,
  type Answers,
} from "@cadrega/contracts";
import { Icon, useCell, useConversation } from "./ui";
import { Attachments, type DraftAttachment } from "./Attachments";
import {
  ATTACHMENT_LIMITS,
  clipboardSources,
  prepareInline,
  storeSource,
  type AttachSource,
} from "./attach";
import { compactLabel } from "./ModelPicker";
import { modelStore } from "./models";
import { ContextUsage } from "./ContextUsage";
import "./questions.css";
import { useVoiceRecorder } from "./voiceRecorder";
import { appendTranscript } from "@cadrega/client";
import { PermissionCard } from "./PermissionCard";
import { remoteComputer } from "./settings/workWhere";
import { inOtherWindow } from "./inWindow";

/** `questions={false}` when the chat answers them in place (the Bot view). */
export function Approvals({
  client,
  conversationId,
  questions = true,
  deferred = [],
}: {
  client: Client;
  conversationId: string;
  questions?: boolean;
  deferred?: Conversation["deferredQuestions"];
}) {
  const approvals = useCell(client.approvals).filter((a) => a.conversationId === conversationId);
  const first = deferred[0];
  return (
    <>
      {approvals
        .filter((a) => questions || !a.questions?.length)
        .map((a, index) =>
          a.questions?.length ? (
            <QuestionCard key={a.id} approval={a} client={client} />
          ) : (
            <PermissionCard key={a.id} approval={a} client={client} first={index === 0} />
          ),
        )}
      {/* Keep the draft and selection mounted while a blocking request takes priority. */}
      {first && (
        <QuestionCard
          key={first.id}
          client={client}
          deferredCount={deferred.length}
          hidden={approvals.length > 0}
          approval={{
            id: first.id, conversationId, runId: first.runId, title: first.title, detail: "",
            questions: [{ id: first.id, question: first.title, options: first.options ?? [] }],
          }}
        />
      )}
    </>
  );
}
function QuestionCard({
  approval,
  client,
  deferredCount = 0,
  hidden,
}: {
  deferredCount?: number;
  hidden?: boolean;
  approval: Approval;
  client: Client;
}) {
  const t = useT();
  const questions = approval.questions!;
  const deferred = deferredCount > 0;
  const allowDetails = !deferred && questions.every((question) => question.allowCustomAnswer !== false);
  const [index, setIndex] = useState(0),
    [collapsed, setCollapsed] = useState(deferred);
  const [answers, setAnswers] = useState<Answers>({}),
    [skipped, setSkipped] = useState<string[]>([]);
  const [custom, setCustom] = useState<Record<string, string>>({}),
    [other, setOther] = useState<Record<string, boolean>>({});
  const [details, setDetails] = useState(""),
    [files, setFiles] = useState<DraftAttachment[]>([]),
    [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null),
    composer = useRef<HTMLDivElement>(null);
  const uploads = useRef(new Map<string, AbortController>()),
    filesRef = useRef(files);
  filesRef.current = files;
  useEffect(
    () => () => {
      for (const controller of uploads.current.values()) controller.abort();
    },
    [],
  );
  const conversation = useConversation(client, approval.conversationId),
    catalog = useCell(modelStore(client).catalog);
  const simple = !!conversation?.bot;
  const voiceAccount = conversation?.runningProvider === "codex" ? conversation.runningProviderInstanceId ?? "codex:default" : conversation?.provider === "codex" ? instanceId(conversation) : "codex:default";
  const voiceEnabled = catalog.voiceAccounts?.[voiceAccount] ?? (voiceAccount === "codex:default" && catalog.voice);
  const voice = useVoiceRecorder({ client, accountId: voiceAccount, cwd: conversation?.cwd ?? "", onText: text => setDetails(current => appendTranscript(current, text)) });
  const selection = {
    provider:
      conversation?.runningProvider ?? conversation?.provider ?? "codex",
    providerInstanceId: conversation?.runningProviderInstanceId ?? conversation?.providerInstanceId,
    model: conversation?.model ?? "",
    effort: conversation?.effort ?? "",
    fast: conversation?.fast ?? false,
  } as const;
  const model = catalog.models.find(
    (m) => modelMatches(m, selection),
  );
  const q = questions[index]!,
    loading = files.some((f) => f.loading);
  const submitted = Object.fromEntries(
    questions.map((question) => {
      const chosen = answerValues(answers[question.id]);
      const extra = question.allowCustomAnswer !== false && other[question.id] ? custom[question.id]?.trim() : "";
      return [
        question.id,
        question.multiSelect
          ? [...chosen, ...(extra ? [extra] : [])]
          : extra || chosen[0] || "",
      ];
    }),
  );
  const selected = answerValues(submitted[q.id]);
  const choose = (option: string) => {
    if (busy) return;
    setSkipped(skipped.filter((id) => id !== q.id));
    setAnswers({
      ...answers,
      [q.id]: q.multiSelect
        ? selected.includes(option)
          ? answerValues(answers[q.id]).filter((v) => v !== option)
          : [...answerValues(answers[q.id]), option]
        : option,
    });
    if (!q.multiSelect) setOther({ ...other, [q.id]: false });
  };
  const finish = async (values: Answers, omitted: string[]) => {
    const missing = questions.findIndex(
      (question) => !questionsAnswered([question], values, omitted),
    );
    if (missing >= 0) {
      setIndex(missing);
      return;
    }
    setBusy(true);
    try {
      if (deferred) {
        await client.request({
          method: "question.reply", id: approval.id, runId: approval.runId, conversationId: approval.conversationId,
          answer: omitted.includes(q.id) ? null : answerValues(values[q.id])[0]!,
        });
        return;
      }
      await client.request({
        method: "approval.resolve",
        conversationId: approval.conversationId,
        runId: approval.runId,
        id: approval.id,
        allow: true,
        answers: values,
        skipped: omitted,
        details: allowDetails ? details : "",
        attachments: allowDetails ? files.map((f) => f.id) : [],
      });
    } catch (e) {
      client.error.set(String(e));
      setBusy(false);
    }
  };
  const next = (skip = false) => {
    if (busy || loading || (simple && voice.state !== "idle")) return;
    const omitted = skip
      ? [...new Set([...skipped, q.id])]
      : skipped.filter((id) => id !== q.id);
    const values = skip ? { ...submitted, [q.id]: [] } : submitted;
    if (skip) {
      setAnswers({ ...answers, [q.id]: [] });
      setOther({ ...other, [q.id]: false });
    }
    setSkipped(omitted);
    if (index < questions.length - 1) setIndex(index + 1);
    else void finish(values, omitted);
  };
  const upload = async (incoming: AttachSource[]) => {
    for (const source of incoming) {
      const file = source.file;
      if (simple && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        client.error.set(t("chat.shared.youCanAttachPNGJPEGGIFOr"));
        continue;
      }
      const total = filesRef.current.reduce((n, f) => n + f.size, 0);
      if (
        filesRef.current.length >= MAX_ATTACHMENTS ||
        file.size > MAX_ATTACHMENT_BYTES ||
        total + file.size > MAX_MESSAGE_ATTACHMENT_BYTES
      ) {
        client.error.set(ATTACHMENT_LIMITS);
        break;
      }
      const id = crypto.randomUUID(),
        controller = new AbortController();
      uploads.current.set(id, controller);
      const update = (next: DraftAttachment[]) => {
        filesRef.current = next;
        setFiles(next);
      };
      update([
        ...filesRef.current,
        {
          id,
          name: file.name,
          type: file.type,
          size: file.size,
          loading: true,
        },
      ]);
      try {
        const saved = await storeSource(client, source, controller.signal);
        await prepareInline(client, saved, file, controller.signal);
        update(filesRef.current.map((f) => (f.id === id ? saved : f)));
      } catch (error) {
        update(filesRef.current.filter((f) => f.id !== id));
        if (!controller.signal.aborted)
          client.error.set(error instanceof Error ? error.message : String(error));
      } finally {
        uploads.current.delete(id);
      }
    }
  };
  return (
    <div className="question-interaction" hidden={hidden} inert={hidden}>
      <section
        className="question-card"
        // Its answers (Skip, Continue) act on another Computer's page only on a card still for a moment (surfaces/arming.ts).
        {...armAnchor(`card:${approval.conversationId}:${approval.id}`)}
        aria-label={questions.length > 1 ? t("composer.approvals.questions") : t("composer.approvals.question")}
        onKeyDown={(event) => {
          if (event.metaKey || event.ctrlKey || event.altKey) return;
          if ((event.target as HTMLElement).matches("input,textarea")) return;
          const option =
            event.key.length === 1
              ? event.key.toUpperCase().charCodeAt(0) - 65
              : -1;
          if (option >= 0 && option < q.options.length) {
            event.preventDefault();
            choose(q.options[option]!);
          }
        }}
      >
        {deferred ? (
          <button type="button" className="question-later" aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}>
            <span>{tPlural("composer.approvals.pending", deferredCount)} · {collapsed ? q.question : t("composer.approvals.later")}</span>
            <span aria-hidden="true">{collapsed ? "+" : "−"}</span>
          </button>
        ) : <header>
          <span>{questions.length > 1 ? t("composer.approvals.questions") : t("composer.approvals.question")}</span>
          <button
            aria-label={collapsed ? t("composer.approvals.expandQuestions") : t("composer.approvals.collapseQuestions")}
            aria-expanded={!collapsed}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? "+" : "−"}
          </button>
        </header>}
        {!collapsed && (
          <>
            {approval.recovery && (
              <p className="question-recovery">
                {t("composer.approvals.thePreviousTurnWasInterruptedContinueStarts")}
              </p>
            )}
            <div className="question-prompt" id={`question-${approval.id}`}>
              {q.question}
            </div>
            {q.multiSelect && (
              <div className="question-hint">{t("composer.approvals.selectAllThatApply")}</div>
            )}
            <div
              className="question-options"
              role="group"
              aria-labelledby={`question-${approval.id}`}
            >
              {q.options.map((option, i) => (
                <button
                  key={option}
                  className="question-option"
                  role={q.multiSelect ? "checkbox" : "radio"}
                  aria-checked={selected.includes(option)}
                  disabled={busy}
                  onClick={() => choose(option)}
                >
                  <span className="question-letter">
                    {String.fromCharCode(65 + i)}
                  </span>
                  <span className="question-option-copy">
                    {option}
                    {q.descriptions?.[option] && (
                      <small>{q.descriptions[option]}</small>
                    )}
                  </span>
                </button>
              ))}
              {q.allowCustomAnswer !== false && <label
                className="question-option question-other"
                data-selected={!!other[q.id]}
              >
                <span className="question-letter">
                  {String.fromCharCode(65 + q.options.length)}
                </span>
                <input
                  aria-label={deferred ? t("composer.approvals.toQuestion", { question: q.question }) : t("composer.approvals.otherAnswer", { question: q.question })}
                  maxLength={deferred ? 24000 : undefined}
                  placeholder={deferred ? t("composer.approvals.write") : t("composer.approvals.other")}
                  value={custom[q.id] ?? ""}
                  disabled={busy}
                  onFocus={() => {
                    setOther({ ...other, [q.id]: true });
                    if (!q.multiSelect) setAnswers({ ...answers, [q.id]: "" });
                  }}
                  onChange={(event) => {
                    setCustom({ ...custom, [q.id]: event.target.value });
                    setSkipped(skipped.filter((id) => id !== q.id));
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      questionsAnswered([q], submitted)
                    ) {
                      event.preventDefault();
                      next();
                    }
                  }}
                />
              </label>}
            </div>
            <footer>
              {questions.length > 1 && (
                <div className="question-pagination">
                  <button
                    aria-label={t("composer.approvals.previousQuestion")}
                    disabled={busy || index === 0}
                    onClick={() => setIndex(index - 1)}
                  >
                    <Icon name="left" />
                  </button>
                  <span>
                    {index + 1} {t("composer.approvals.of")} {questions.length}
                  </span>
                  <button
                    aria-label={t("composer.approvals.nextQuestion")}
                    disabled={busy || index === questions.length - 1}
                    onClick={() => setIndex(index + 1)}
                  >
                    <Icon name="right" />
                  </button>
                </div>
              )}
              <button
                className="question-skip"
                {...armControl}
                disabled={busy || loading || (simple && voice.state !== "idle")}
                onClick={() => next(true)}
              >
                {deferred ? t("composer.approvals.dismiss") : t("composer.approvals.skip")}
              </button>
              <button
                className="question-continue"
                {...armControl}
                disabled={busy || loading || (simple && voice.state !== "idle") || !questionsAnswered([q], submitted)}
                onClick={() => next()}
              >
                {deferred
                  ? busy ? t("chat.shared.sending") : conversation?.runId && !conversation.canSteer ? t("composer.approvals.queue") : t("composer.approvals.reply")
                  : busy
                  ? t("chat.shared.sending")
                  : index < questions.length - 1
                    ? t("chat.shared.next")
                    : t("composer.approvals.continue")}
                <span aria-hidden="true">↵</span>
              </button>
            </footer>
          </>
        )}
      </section>
      {allowDetails && <div className="question-composer" ref={composer}>
        <Attachments
          files={files}
          client={client}
          onRemove={(id) => {
            uploads.current.get(id)?.abort();
            const next = filesRef.current.filter((f) => f.id !== id);
            filesRef.current = next;
            setFiles(next);
          }}
        />
        <div className="question-composer-row">
          <input
            type="file"
            accept={simple ? "image/png,image/jpeg,image/gif,image/webp" : undefined}
            multiple
            hidden
            ref={fileInput}
            onChange={(event) => {
              void upload(
                [...(event.target.files ?? [])].map((file) => ({
                  file,
                  path: window.cadregaDesktop?.pathForFile?.(file) || undefined,
                })),
              );
              event.target.value = "";
            }}
          />
          <button
            className="question-add"
            aria-label={t("composer.approvals.attachDetailsToAnswers")}
            disabled={busy || loading || (simple && voice.state !== "idle")}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="plus" />
          </button>
          <textarea
            rows={1}
            aria-label={t("composer.approvals.additionalAnswerDetails")}
            placeholder={t("composer.approvals.addMoreOptionalDetails")}
            value={details}
            disabled={busy}
            onChange={(event) => setDetails(event.target.value)}
            onPaste={(event) => {
              const sources = clipboardSources(event.clipboardData);
              if (sources.length) {
                event.preventDefault();
                void upload(sources);
                return;
              }
              // Details are capped at 24,000 characters: longer text goes as a file.
              const text = event.clipboardData.getData("text/plain");
              if (!simple && details.length + text.length > 24_000) {
                event.preventDefault();
                void upload([
                  { file: new File([text], t("chat.shared.pastedTextTxt"), { type: "text/plain" }) },
                ]);
              }
            }}
          />
          {!simple && <span className="question-model">
            {compactLabel(selection, model)}
            <Icon name="lock" />
          </span>}
          {/* Another Computer's page: its dictation is that Computer's (the door refuses
              `voice.transcribe`), as the composer's. */}
          {!inOtherWindow() && <button
            className="question-mic"
            disabled={!simple || !(voice.engine === "codex" ? voiceEnabled : voice.engineStatus?.available !== false) || !client.transport.transcribe || busy || voice.state === "transcribing"}
            aria-label={voice.state === "recording" ? t("composer.approvals.stopDictation") : t("composer.approvals.dictateAnswerDetails")}
            aria-pressed={voice.state === "recording"}
            title={t("composer.approvals.dictateAnswerDetails")}
            onClick={voice.toggle}
          >
            <Icon name="mic" />
          </button>}
        </div>
      </div>}
      {!simple && !deferred && <div className="question-environment">
        <span>
          <Icon name="laptop" />
          {/* Where this chat runs: the Computer's name in a page of another Computer, as the
              context bar's «Lavora in» says it (workWhere.ts); this Mac's chats as before. */}
          {remoteComputer() ?? t("composer.approvals.thisMac")}
          <Icon name="down" />
        </span>
        {conversation && (
          <ContextUsage
            client={client}
            conversation={conversation}
            selection={selection}
            composer={composer}
          />
        )}
      </div>}
    </div>
  );
}
