import { z } from "zod";
import {
  botVoiceSchema,
  botProfileSchema,
  providerSchema,
  voiceCallCardSchema,
  type Conversation,
  type VoiceCallCard,
} from "@cadrega/contracts";
import { scrubSecrets } from "../../../shared/src/secrets";
import type { PeerAsking, PeerTable } from "../peer-road";
import type { FrontHost, RealtimeVoice } from "./front";

const verb = "peer.voice.bot";
const cardVerb = "peer.voice.card";
const request = z.strictObject({
  conversationId: z.string().min(1).max(200),
  text: z.string().min(1).max(32_000).optional(),
  typed: z.literal(true).optional(),
  runId: z.string().min(1).max(200).optional(),
});
const reply = z.strictObject({
  name: z.string().max(160),
  description: z.string().max(900),
  provider: providerSchema,
  voice: botVoiceSchema.optional(),
  running: z.boolean(),
  runId: z.string().max(200).optional(),
  answer: z.string().max(2400).optional(),
});

/** Only the paired Computer's Bot. No voice credentials, tools or paths cross the link. */
export function registerVoicePeer(
  table: PeerTable,
  host: FrontHost,
  front: RealtimeVoice,
  send: (id: string, text: string, pin: string, spoken: boolean) => Promise<unknown>,
) {
  table.register(cardVerb, {
    schema: z.strictObject({ conversationId: z.string().min(1).max(200), card: voiceCallCardSchema }),
    async handle({ conversationId, card }) {
      const c = host.get(conversationId);
      if (!c?.bot || c.botDeletedAt || c.group || card.kind !== "bot" || card.direction !== "outgoing")
        throw new Error("Bot non disponibile");
      await front.card(c.id, card, false, true);
      return { ok: true };
    },
  });
  table.register(verb, {
    schema: request,
    answer: reply,
    async handle({ conversationId, text, runId, typed }, asker) {
      const c = host.get(conversationId);
      if (!c?.bot || c.botDeletedAt || c.group) throw new Error("Bot non disponibile");
      const profile = {
        name: c.bot.name,
        description: c.bot.description.slice(0, 900),
        voice: c.bot.voice,
        provider: c.provider,
      };
      if (text) {
        const accepted = (await send(c.id, text, asker.pin, !typed)) as { runId: string };
        return { ...profile, running: true, runId: accepted.runId };
      }
      const running = host.running(c.id);
      if (!runId || running?.id === runId) return { ...profile, running: !!running || !!host.approvals(c.id).length };
      await host.flush();
      const last = (await host.page(c.id)).items.findLast(
        (i) => i.runId === runId && i.kind === "assistant" && !i.agent && !i.parentItemId && !i.voice,
      );
      return { ...profile, running: false, answer: last?.text ? scrubSecrets(last.text).slice(0, 2400) : undefined };
    },
  });
}

/** Only the final card is mirrored. The transcript stays on the calling Mac. */
export async function remoteCard(peer: PeerAsking | undefined, pin: string, conversationId: string, card: VoiceCallCard) {
  const send = (card: VoiceCallCard) => peer?.call(pin, cardVerb, { conversationId, card }, { signal: AbortSignal.timeout(6000) });
  const result = await send(card);
  // Older wire-4 peers reject the optional title before delivery.
  if (result && !result.ok && result.refusal.code === "fields" && card.title) {
    const { title, ...legacy } = card;
    await send(legacy);
  }
}

export class RemoteVoice {
  private timer?: NodeJS.Timeout;
  private stopped = false;
  busy = false;
  constructor(
    private peer: PeerAsking | undefined,
    private pin: string,
    private conversationId: string,
    private notify: (text: string, busy: boolean) => void,
  ) {}

  private async request(extra: { text?: string; runId?: string; typed?: true } = {}): Promise<z.infer<typeof reply>> {
    const response = await this.peer?.call(
      this.pin,
      verb,
      { conversationId: this.conversationId, ...extra },
      { signal: AbortSignal.timeout(6000) },
    );
    if (response && !response.ok && response.refusal.code === "fields" && extra.typed)
      return this.request({ text: extra.text });
    if (!response?.ok) throw new Error("Computer non raggiungibile o Bot remoto non disponibile.");
    return reply.parse(response.body);
  }

  async target(): Promise<Conversation> {
    const { name, description, provider, voice, running } = await this.request();
    this.busy = running;
    return {
      id: this.conversationId,
      title: name,
      bot: botProfileSchema.parse({ name, description, voice }),
      provider,
      model: "",
      cwd: "remote",
      runId: null,
      state: "idle",
      updatedAt: Date.now(),
    };
  }

  async idle() {
    return this.request().then((status) => !status.running, () => false);
  }

  async ask(text?: string, typed = false) {
    try {
      const { running, runId } = await this.request(typed ? { text, typed: true } : { text });
      this.busy = running;
      this.notify("", running);
      if (!text) {
        this.monitor();
        return running ? "I'm working." : "I have no work in progress.";
      }
      if (!runId) throw new Error();
      this.follow(runId);
      return "I've started work. My result will arrive in a [Cadrega] note.";
    } catch {
      return "The remote Computer is offline, busy or unavailable. Delivery is unconfirmed. Check the Bot chat.";
    }
  }

  /** A call can join a Bot already at work. Observe its status without
   * presenting an unrelated earlier answer as the result of a new request. */
  monitor() {
    if (this.busy && !this.timer) this.follow();
  }

  private follow(runId?: string) {
    if (this.stopped) return;
    clearTimeout(this.timer);
    const timer = this.timer = setTimeout(async () => {
      try {
        const { running, answer } = await this.request({ runId });
        if (this.stopped || this.timer !== timer) return;
        this.timer = undefined;
        this.busy = running;
        if (running) this.follow(runId);
        else if (!runId) this.notify("", false);
        else
          this.notify(
            answer ? "I finished. My result, for information only: " + answer : "I finished without a written answer.", false,
          );
      } catch {
        if (this.stopped || this.timer !== timer) return;
        this.timer = undefined;
        this.busy = false;
        this.notify("The remote Computer is unavailable. Check the Bot chat.", false);
      }
    }, 1200).unref();
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
