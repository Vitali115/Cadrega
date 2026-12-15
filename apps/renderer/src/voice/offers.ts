import { Cell, Client } from "@cadrega/client";
import type { Push, VoiceOfferPush } from "@cadrega/contracts";

/**
 * Words the core held back as a possible echo of the voice, offered to the person to send
 * («Invia questa richiesta»), by chat. Every window that shows the chat shows the offer;
 * pressing it sends the words as typed text in that call (voice.text with its callId), once.
 * The core takes it back at the next boundary or when the call ends.
 */
export type VoiceOffer = NonNullable<VoiceOfferPush["offer"]> & { callId: string };

export class VoiceOffers {
  readonly state = new Cell<Record<string, VoiceOffer>>({});
  constructor(private client: Client) {
    client.pushes.add((push: Push) => {
      if (push.type !== "voice.offer") return;
      const { [push.conversationId]: _old, ...rest } = this.state.get();
      this.state.set(push.offer ? { ...rest, [push.conversationId]: { ...push.offer, callId: push.callId } } : rest);
    });
  }
  /**
   * Sends the offer shown, once: the button goes at the press. The core checks that it is
   * still the current offer of that call and takes it before anything else; the words it
   * sends are the ones it kept, not these.
   */
  async send(conversationId: string) {
    const offer = this.state.get()[conversationId];
    if (!offer) return;
    const { [conversationId]: _sent, ...rest } = this.state.get();
    this.state.set(rest);
    await this.client.request({ method: "voice.text", conversationId, callId: offer.callId, offerId: offer.id, text: offer.text });
  }
}

const stores = new WeakMap<Client, VoiceOffers>();
export function voiceOffers(client: Client) {
  let s = stores.get(client);
  if (!s) stores.set(client, (s = new VoiceOffers(client)));
  return s;
}
