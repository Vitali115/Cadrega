import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  BOT_PHOTO_MAX_BYTES,
  BOT_PHOTO_WORDS,
  botColor,
  botShape,
  defaultBotLook,
  type BotProfile,
  type Conversation,
} from "@cadrega/contracts";
import { otherComputer, servesOtherComputer } from "../inWindow";
import { classifyRemoteBotUpdateError } from "./remoteBotPanelModel";
import { CharacterPicker } from "./CharacterPicker";
import { PhotoCrop } from "./PhotoCrop";
import { useT } from "../i18n";

const MAX_BYTES = 25 * 1024 * 1024;

/**
 * Grok Bot's avatar editor (`chunk-agent-avatar-editor`): 296 px under the
 * big avatar, over the name and the tabs; it opens and closes in one frame,
 * on Escape or a click elsewhere. A pick is saved at once and the editor
 * stays. "Genera" needs an image model Cadrega does not have: Bot and Carica.
 */
export function AvatarEditor({ client, conversation: c, onClose }: { client: Client; conversation: Conversation; onClose(): void }) {
  const t = useT();
  const bot = c.bot!;
  const [tab, setTab] = useState<"bot" | "upload">("bot");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    const away = (e: PointerEvent) => {
      const t = e.target as Element;
      if (root.current?.contains(t) || t.closest?.(".bp-avatar")) return;
      onClose();
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", away, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", away, true);
    };
  }, [onClose]);
  const remote = servesOtherComputer();
  const save = async (patch: Partial<BotProfile>) => {
    setBusy(true);
    setError("");
    try {
      await client.request({
        method: "bot.update",
        conversationId: c.id,
        ...(remote ? { expectedRevision: c.botRevision ?? 0 } : {}),
        patch,
      } as never);
      await client.refresh();
      return true;
    } catch (e) {
      setError(remote ? classifyRemoteBotUpdateError(e, otherComputer()).message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const take = (f: File | undefined | null) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) return setError(t("bots.avatar.pickImage"));
    if (f.size > MAX_BYTES) return setError(t("bots.avatar.imageTooLarge"));
    setError("");
    setTab("upload");
    setFile(f);
  };
  const look = { shape: botShape(bot.shape), color: botColor(bot.color) };
  const initial = defaultBotLook(c.id);
  const reset = bot.photo
    ? { label: t("bots.avatar.backToBot"), run: () => void save({ photo: "" }) }
    : tab === "bot" && (look.shape !== initial.shape || look.color !== initial.color)
      ? { label: t("bots.avatar.resetDefault"), run: () => void save(initial) }
      : null;
  return (
    <div
      ref={root}
      className="bp-editor"
      role="dialog"
      aria-label={t("bots.avatar.editorLabel")}
      tabIndex={-1}
      onPaste={(e) => {
        if ((e.target as Element).closest("input, textarea")) return;
        const f = [...e.clipboardData.files].find((x) => x.type.startsWith("image/"));
        if (f) {
          e.preventDefault();
          take(f);
        }
      }}
    >
      <div className="bp-editor-bar">
        <div className="bp-editor-tabs" role="tablist" aria-label={t("bots.avatar.sourceLabel")}>
          {(
            [
              ["bot", t("bots.avatar.tabBot")],
              ["upload", t("bots.avatar.tabUpload")],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="bp-tab"
              aria-selected={tab === id}
              onClick={() => {
                setTab(id);
                if (id === "bot") setFile(null);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {reset && (
          <button type="button" className="bp-editor-reset" aria-label={reset.label} disabled={busy} onClick={reset.run}>
            {t("bots.avatar.reset")}
          </button>
        )}
      </div>
      <div className={`bp-editor-body ${tab === "upload" ? "is-tall" : ""}`}>
        {tab === "bot" ? (
          <CharacterPicker
            shape={look.shape}
            color={look.color}
            showRings={!bot.photo}
            onShape={(shape, color) => void save({ shape, ...(color ? { color } : {}), photo: "" })}
            onColor={(color) => void save({ color, photo: "" })}
          />
        ) : file ? (
          <PhotoCrop
            file={file}
            busy={busy}
            armSubject={remote ? `bot-photo:${c.id}:${c.botRevision ?? 0}` : undefined}
            onRestart={() => setFile(null)}
            onSave={async (png) => {
              setBusy(true);
              setError("");
              try {
                if (remote && png.size > BOT_PHOTO_MAX_BYTES) {
                  setError(BOT_PHOTO_WORDS);
                  return;
                }
                if (!client.transport.upload) throw new Error(t("bots.avatar.uploadUnsupported"));
                const uploaded = await client.transport.upload(new File([png], "avatar.png", { type: "image/png" }));
                await client.request({
                  method: "bot.update",
                  conversationId: c.id,
                  ...(remote ? { expectedRevision: c.botRevision ?? 0 } : {}),
                  patch: { photo: uploaded.id },
                } as never);
                await client.refresh();
                onClose();
              } catch (e) {
                setError(remote ? classifyRemoteBotUpdateError(e, otherComputer()).message : String(e));
              } finally {
                setBusy(false);
              }
            }}
          />
        ) : (
          <DropZone onFile={take} />
        )}
        {error && (
          <p className="bp-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

function DropZone({ onFile }: { onFile(f: File | undefined): void }) {
  const t = useT();
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div
      className={`bp-drop ${over ? "is-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFile(e.dataTransfer.files[0]);
      }}
    >
      <p className="bp-drop-text">{t("bots.avatar.dropHint")}</p>
      <p className="bp-drop-or">{t("bots.avatar.dropOr")}</p>
      <button type="button" className="bp-button" onClick={() => input.current?.click()}>
        {t("bots.avatar.browseFiles")}
      </button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => onFile(e.target.files?.[0])} />
    </div>
  );
}
