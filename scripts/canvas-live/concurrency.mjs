import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function concurrencyFixture(row) {
  await mkdir(join(row.cwd, "design"), { recursive: true });
  for (const [name, accent] of [
    ["primary", "#225b42"],
    ["alternative", "#344e95"],
  ]) {
    await writeFile(
      join(row.cwd, "design", `${name}.html`),
      `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${row.key}</title><style>*{box-sizing:border-box}body{margin:0;background:#f4f2eb;color:#20241f;font:17px system-ui}main{max-width:900px;margin:auto;padding:32px 24px}h1{font-size:clamp(28px,5vw,48px);line-height:1.1}section{padding:24px;border-radius:18px;background:white;margin:24px 0}button{font:inherit;background:${accent};color:white;padding:14px 20px;border:0;border-radius:10px}output{display:block;margin:18px 0}.space{min-height:920px}</style><main><p id="identity">${row.key}</p><h1>Le attività di oggi</h1><section><h2>Consegne della squadra</h2><button id="add">Aggiungi consegna</button><output id="count">Consegne: 0</output></section><div class="space"><p>Dettagli e programma operativo.</p></div><button id="finish">Completa giornata</button><output id="done" aria-live="polite"></output></main><script>let count=0;document.querySelector('#add').onclick=()=>{document.querySelector('#count').textContent='Consegne: '+(++count)};document.querySelector('#finish').onclick=()=>{document.querySelector('#done').textContent='Giornata completata ✓'};</script></html>`,
    );
  }
}

export function concurrencyPrompt(row) {
  return `Prova reale autorizzata di Canvas, insieme ad altre nove sessioni. Workspace esclusivo: ${row.cwd}. Artifact: ${row.artifactId}; pagina main. ${row.shared ? "Questo artifact è condiviso con altre due sessioni: lavora solo sui tuoi ID e conserva i loro dati." : "Questo artifact è riservato a te."}

Consegna due proposte funzionanti per l'agenda di una squadra. Parti da design/primary.html e design/alternative.html, già completi. Pubblicale con ID ${row.key}-primary.html e ${row.key}-alternative.html. Mantieni i selettori dei controlli e il testo #identity=${row.key}. Puoi migliorare la leggibilità senza ampliare il compito. Riduci chiamate e trasferimenti inutili; consulta i tool disponibili quando serve. Non modificare Cadrega o altri artifact e non leggere progetti/configurazioni personali.

Verifica entrambe le proposte a 1280x900 e 390x844: due click su #add devono mostrare Consegne: 2 in #count; dopo lo scorrimento #finish deve essere raggiungibile e attivare Giornata completata ✓ in #done. Controlla overflow orizzontale, errori runtime e identità della board. La verifica integrata è un'opzione; puoi usare o scrivere un harness locale se serve una verifica ulteriore, spiegando cosa aggiunge e chiudendo gli eventuali processi a fine lavoro. Non installare dipendenze né avviare altre chat: il carico è già gestito dalla suite.

Registra una nota ${row.key}-facts in basso (x=${row.index * 440}, y=1100, w=400, maxH=300) con i fatti verificati. Se una scrittura restituisce VERSION_CONFLICT, rileggi il minimo necessario e riprova senza sovrascrivere il lavoro altrui. Non scambiare un successo di pubblicazione per una verifica riuscita. Salva run-facts.md con prove, limiti, conflitti e tool scelti. Puoi produrre una sola immagine finale se utile. Rispondi FIRST_PASS_DONE con i fatti, senza consigli sui tool in questo primo giro.`;
}

export const concurrencySteps = (key) => [
  { action: "assert", selector: "#identity", text: key },
  { action: "click", selector: "#add" },
  { action: "click", selector: "#add" },
  { action: "assert", selector: "#count", text: "Consegne: 2" },
  { action: "scroll", selector: "#finish" },
  { action: "assert", selector: "#finish", inViewport: true },
  { action: "click", selector: "#finish" },
  { action: "assert", selector: "#done", text: "Giornata completata ✓" },
];

export async function concurrencyOracle(row, rpc, burst = false) {
  const a = await rpc({ method: "canvas.get", id: row.artifactId });
  const boardIds = ["primary", "alternative"].map(
    (name) => `${row.key}-${name}.html`,
  );
  const checks = await rpc({
    method: "canvas.check",
    input: {
      artifactId: row.artifactId,
      boardIds,
      steps: [
        ...(burst ? [{ action: "wait", ms: 1000 }] : []),
        ...concurrencySteps(row.key),
      ],
    },
  });
  return {
    key: row.key,
    provider: row.provider,
    shared: row.shared,
    boardCount: Object.keys(a.config.boards).length,
    ownBoardsPresent: boardIds.every((id) => !!a.config.boards[id]),
    ownNotePresent: !!a.config.notes[`${row.key}-facts`],
    distinctSources:
      a.assets[boardIds[0]]?.sha256 !== a.assets[boardIds[1]]?.sha256,
    checks,
  };
}
