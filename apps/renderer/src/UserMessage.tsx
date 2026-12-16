import { useT } from "./i18n";
import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Cell, Client } from "@cadrega/client";
import { artifactReferenceKey, chatReferenceKey, type ArtifactReference, type Conversation, type Item } from "@cadrega/contracts";
import { Attachments } from "./Attachments";
import { RoutineLine } from "./bots/routines/RoutineLine";
import "./bots/routines/routines.css";
import { ChatMention } from "./ChatMention";
import { ArtifactTile } from "./ArtifactTile";
import { artifactOpens, openArtifact } from "./artifacts/openArtifact";
import { Composer } from "./Composer";
import { QuestionSummary } from "./QuestionSummary";
import { useCell } from "./ui";
import { BotMessageLine } from "./bots/BotPeers";
import { ModeIcon } from "./Goal";
import { UserMessageActions } from "./UserMessageActions";

/**
 * A sent message: a bubble on the right, its attachments above it, long text
 * clamped behind a fade. Clicking the message that opened a turn reopens it in
 * place as the full-width composer, which pins to the top while it is edited.
 * Steers and answers given mid-turn are part of the flow and stay as they are.
 */
export const UserMessage = memo(function UserMessage({
  cell,
  client,
  conversation,
  editing,
  onEdit,
  onClose,
  onFork,
}: {
  cell: Cell<Item>;
  client: Client;
  conversation?: Conversation;
  editing: boolean;
  onEdit: (id: string) => void;
  onClose: (sent?: boolean) => void;
  /** Opens a chat made from this one ("Biforca da qui") or attached to the message. */
  onFork?: (id: string) => void;
}) {
  const t = useT();
  const item = useCell(cell);
  const text = useRef<HTMLDivElement>(null);
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = text.current;
    if (!el) return;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [item.text, editing]);
  if (item.botMessage) return <BotMessageLine item={item} client={client} />;
  // A routine's run opens with its own line, not the person's words (docs/routine.md).
  if (item.routine) return <RoutineLine item={item} />;
  // Taken back before the agent read it: it went back to the composer.
  if (item.userInput?.delivery === "withdrawn" && !item.userInput.seenAt)
    return null;
  if (item.questionnaire)
    return (
      <div data-item-id={item.id}>
        <QuestionSummary response={item.questionnaire} />
        <Attachments files={item.attachments ?? []} client={client} />
      </div>
    );
  if (editing && conversation)
    return (
      <div className="user-turn is-editing" data-item-id={item.id}>
        <Composer
          client={client}
          conversation={conversation}
          cwd={conversation.cwd}
          onCreated={async () => {}}
          edit={{
            id: item.id,
            text: item.text,
            files: item.attachments ?? [],
            chats: item.chats,
            artifacts: item.artifacts,
            onClose,
          }}
        />
      </div>
    );
  const editable = !!conversation && !item.userInput;
  const open = () => onEdit(item.id);
  // The bubble is the message's way to its editor; with pictures or artifacts alone (a click on them
  // opens them) the editor is offered in the actions row instead.
  const bubble = !!item.text.trim() || !!item.chats?.length;
  return (
    <div className="user-turn" data-item-id={item.id}>
      <div className="user-turn-media">
        <Attachments
          files={item.attachments ?? []}
          client={client}
          // Artefatti v3: its artifacts beside its pictures, with the shape of the thing; a click opens one.
          after={item.artifacts?.map((artifact) => (
            <ArtifactTile
              key={artifactReferenceKey(artifact)}
              client={client}
              artifact={artifact}
              place="message"
              {...(artifactOpens(artifact) ? { onOpen: (ref: ArtifactReference) => void openArtifact(client, ref, conversation?.id) } : {})}
            />
          ))}
        />
      </div>
      {bubble && (
        <div
          className="user-message runtime-message"
          {...(editable && {
            role: "button",
            tabIndex: 0,
            "aria-label": t("chat.userMessage.editText"),
            onClick: () => {
              // A text selection keeps its own gesture.
              if (!getSelection()?.toString()) open();
            },
            onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                open();
              }
            },
          })}
        >
          <div
            ref={text}
            className={`user-text ${clamped ? "is-clamped" : ""}`}
          >
            {item.chats?.map((chat) => <ChatMention key={chatReferenceKey(chat)} chat={chat} source={conversation?.id} place="message" onOpen={onFork} />)}
            {item.text}
          </div>
        </div>
      )}
      {item.modes?.includes("goal") && <span className="goal-sent"><ModeIcon mode="goal" />{t("composer.goal.sent")}</span>}
      <UserMessageActions
        client={client}
        item={item}
        conversation={conversation}
        onFork={onFork}
        {...(editable && !bubble ? { onEdit: open } : {})}
      />
    </div>
  );
});
