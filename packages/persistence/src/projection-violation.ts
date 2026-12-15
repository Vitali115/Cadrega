import { words } from "./start-words";

/** Only fixed projection invariants may be included in a row diagnosis. */
const expectations = {
  "Activity metadata exceeded its budget": "i metadati dell’attività superano il limite",
  "Checkpoint kind does not match the turn's provider": "il tipo di checkpoint deve corrispondere al provider del turno",
  "Context observation native session/turn mismatch": "observation deve corrispondere alla sessione e al turno",
  "Event does not belong to an active run": "context deve indicare un turno attivo",
  "Event identity reused with different content": "eventId deve identificare un solo evento con lo stesso contenuto",
  "Event session generation mismatch": "context deve indicare la generazione della sessione del turno",
  "Event turn identity mismatch": "turnId deve corrispondere al turno nel contesto",
  "Invalid question checkpoint": "checkpoint deve contenere una domanda per questa chat",
  "Invalid session generation": "session.generation deve seguire la generazione precedente",
  "Invalid turn start": "turn deve appartenere alla chat e avere stato running",
  "Item does not belong to this turn": "itemId deve appartenere al turno",
  "Item exceeded the storage limit": "la dimensione dell’elemento supera il limite di archiviazione",
  "Launch identity already made another chat": "launch.id deve identificare una sola chat",
  "Launch identity needs the archive's launch index": "launch.id richiede l’indice dei lanci dell’archivio",
  "Native session identity cannot change within a binding": "session deve mantenere la stessa identità nativa",
  "Native update after turn completion": "i riferimenti nativi possono cambiare solo durante un turno attivo",
  "Outbox revision or conversation mismatch": "message.conversationId deve corrispondere alla chat e message.revision deve essere 1 per il primo messaggio o la revisione precedente più uno",
  "Part identity changed": "l’identità della parte deve restare la stessa",
  "Part revision mismatch": "la revisione della parte deve seguire la precedente",
  "Part update after item completion": "la parte deve appartenere a un elemento aperto",
  "Phase update after turn completion": "la fase può cambiare solo durante un turno attivo",
  "Session conversation mismatch": "session.conversationId deve corrispondere alla chat",
  "Session does not belong to the active turn": "session deve appartenere al turno attivo",
  "Session end cursor may only advance when its turn settles": "il cursore della sessione può avanzare solo a turno concluso",
  "Too many item parts": "il numero di parti supera il limite",
  "Turn already completed": "il turno deve essere ancora attivo",
  "Turn already started": "turn.id deve identificare un turno nuovo",
  "Unknown activity": "l’attività deve esistere",
  "Unknown item or item exceeded the 8 MB storage limit": "itemId deve indicare un elemento aperto entro il limite di 8 MB",
  "Unknown part owner": "la parte deve appartenere a un elemento esistente",
  "Unknown turn": "turnId deve indicare un turno esistente",
  "Unsupported event type": "type deve indicare un tipo di evento supportato",
  "Workspace diff conversation mismatch": "diff.conversationId deve corrispondere alla chat"
};

/** The expectations' texts, in a fixed order: a row diagnosis stating one crosses the worker by its code. */
export const EXPECTATIONS: readonly string[] = Object.values(expectations);

export class ProjectionViolation extends Error {
  readonly expectation: string;
  constructor(invariant: keyof typeof expectations) {
    super(words(invariant));
    this.expectation = expectations[invariant];
  }
}
