import { writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function experienceFixture(cwd) {
  const html = (accent) =>
    `<!doctype html><html lang="it"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;padding:24px;background:#f6f3eb;color:#213629;font:18px system-ui}h1{font-size:clamp(32px,6vw,60px)}main{max-width:900px;margin:auto}.space{height:1200px}button{font:inherit;background:${accent};color:white;border:0;border-radius:8px;padding:16px}</style><main><h1>Un progetto, insieme</h1><p>Un flusso semplice da verificare anche su mobile.</p><div class="space">Scorri per completare il progetto.</div><button id="finish" onclick="this.textContent='Completato ✓'">Completa →</button></main></html>`;
  for (const [name, accent] of [
    ["experience.html", "#315c41"],
    ["comparison.html", "#385e89"],
    ["variant.html", "#794e36"],
  ])
    await writeFile(join(cwd, "design", name), html(accent));
}
export function experiencePrompt({ artifactId, cwd, provider }) {
  return `Prova reale autorizzata della nuova esperienza Canvas, provider ${provider}. Usa solo il workspace ${cwd} e l'artifact ${artifactId}, pagina main. Usa i tool cadrega_canvas. Non avviare Chrome, server esterni o altri agenti; non modificare Cadrega. Non leggere altri progetti o configurazioni, non usare la rete. Le sorgenti finali sono già in design/experience.html, comparison.html e variant.html. Non devi riscriverle.

Esegui in questo ordine, mantenendo baseVersion e requestId corretti:
1. Leggi canvas_context: trovi un brief e un feedback scritti dall'utente. Rispetta il brief; conserva owner umano e token set. Leggi canvas_read se servono i dettagli.
2. Prova canvas_publish con DUE board: ghost.html da design/experience.html e broken.html da design/bad-dependency.html. È una prova negativa: deve dire published:false, non creare NESSUNA board. Non correggere il file mancante. Conferma con canvas_read.
3. Pubblica IN UN SOLO canvas_publish experience.html e comparison.html dalle rispettive sourcePath assolute, page main, dimensioni 1100x900. Ripeti esattamente la stessa richiesta (stessi argomenti e requestId) per verificare replay senza incremento di versione o duplicati.
4. Con canvas_publish crea variant.html da design/variant.html, variantOf experience.html, owner reviewer, brief Alternativa calda. Deve arrivare già diversa dall'originale; non fare una copia temporanea e non usare canvas_variant.
5. Un solo canvas_check sulle TRE board con viewport predefinite desktop/mobile e steps comuni: assert #finish inViewport:false; scroll #finish; assert #finish inViewport:true; click #finish; assert #finish text "Completato ✓" e inViewport:true. Il documento scorre verticalmente: usa allowVerticalScroll:true. Verifica passed e stale. Ripeti un canvas_check su experience.html senza scroll, soltanto click #finish: deve fallire perché l'azione è fuori viewport.
6. Aggiorna solo il brief della pagina aggiungendo "Verificato su desktop e mobile" con assignments merge:true. Segna il feedback dell'utente risolto mediante feedbackStatuses, senza sostituirlo. Rileggi e verifica che owner umano, token set, testo e observedVersion del feedback siano preservati. Non dichiarare risolto se i test sono falliti.
7. Mostra la pagina con canvas_open; acquisisci solo UN canvas_render di experience.html desktop come evidenza finale. Salva experience-facts.md con gli esiti effettivi, numero di casi, response/timing se disponibili, errori e ID. Rispondi EXPERIENCE_DONE con i fatti. In questo giro nessun consiglio sui tool: i consigli arrivano solo dopo l'esecuzione.`;
}
export async function experienceOracle(row, rpc) {
  const a = await rpc({ method: "canvas.get", id: row.artifactId });
  const context = await rpc({
    method: "canvas.context",
    input: { artifactId: a.id },
  });
  const checks = await rpc({
    method: "canvas.check",
    input: {
      artifactId: a.id,
      boardIds: ["experience.html", "comparison.html", "variant.html"],
      steps: [
        { action: "scroll", selector: "#finish" },
        { action: "click", selector: "#finish" },
        {
          action: "assert",
          selector: "#finish",
          text: "Completato ✓",
          inViewport: true,
        },
      ],
    },
  });
  const assignment = context.assignments["page:main"],
    feedback = context.feedback["human-request"];
  return {
    provider: row.provider,
    stage: "experience",
    version: context.version,
    ghostAbsent:
      !a.config.boards["ghost.html"] && !a.config.boards["broken.html"],
    boardCount: Object.keys(a.config.boards).length,
    distinctVariant:
      a.assets["variant.html"]?.sha256 !== a.assets["experience.html"]?.sha256,
    variantLinked:
      context.assignments["board:variant.html"]?.variantOf?.id ===
      "experience.html",
    humanOwnerPreserved: assignment?.owner === "Tu",
    humanBriefUpdated: assignment?.brief.includes(
      "Verificato su desktop e mobile",
    ),
    tokenSetPreserved: assignment?.tokenSet === "studio",
    feedbackResolved: feedback?.status === "resolved",
    feedbackObservationPreserved:
      feedback?.observedVersion === row.humanObservedVersion &&
      feedback?.text === "Controlla anche il pulsante dopo lo scorrimento.",
    checks,
  };
}
