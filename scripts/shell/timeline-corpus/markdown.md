# Il timeline nativo: cosa deve saper disegnare

Questa risposta mette insieme **tutto** quello che il Markdown di una chat può contenere, così che un renderer nativo possa essere giudicato blocco per blocco. È lunga di proposito: *ogni* forma compare almeno una volta, e alcune più volte in contesti diversi.

## Titoli di ogni livello

### Terzo livello, il più comune nelle risposte

#### Quarto livello

##### Quinto livello

###### Sesto livello, quasi mai usato

Un paragrafo dopo i titoli, con **grassetto**, *corsivo*, ***entrambi***, ~~barrato~~, `codice in linea` e un [collegamento](https://example.com/timeline "Il titolo del collegamento"). Le parole in `codice` possono stare anche in mezzo a una frase lunga che va a capo più volte, come questa, che continua finché la riga non è piena e il testo deve per forza scendere alla riga successiva.

## Elenchi

- Primo punto, breve.
- Secondo punto, abbastanza lungo da andare a capo almeno una volta quando la colonna è stretta, con un `percorso/del/file.ts` in mezzo.
  - Un punto annidato al secondo livello.
  - Un altro, con **grassetto** dentro.
    - Terzo livello, il più profondo che una risposta usa davvero.
    - Ancora terzo livello.
- Terzo punto, di nuovo al primo livello.

1. Il primo passo numerato.
2. Il secondo passo, con un elenco puntato dentro:
   - una cosa da controllare;
   - un'altra cosa da controllare.
3. Il terzo passo, con un elenco numerato dentro:
   1. il sottopasso uno;
   2. il sottopasso due, più lungo, che va a capo e deve allinearsi sotto il proprio testo e non sotto il numero.
10. Un elenco può saltare numeri: questo è il decimo.

Un elenco che parte da un numero diverso da uno:

7. sette
8. otto

Le cose da fare, come le scrive un agente:

- [x] Leggere `Transcript.tsx` e capire dove nascono le righe.
- [x] Misurare le righe del timeline nella pagina.
- [ ] Disegnare lo stesso timeline in GPUI.
- [ ] Confrontare i due disegni blocco per blocco.

## Tabelle

| Ruolo | Allineato a sinistra | Al centro | A destra |
| :--- | :--- | :---: | ---: |
| Prosa | 18 px | 30 px | 1,00 |
| Codice | 14 px | 24 px | 0,78 |
| Titolo di secondo livello, con una cella abbastanza lunga da andare a capo | 23 px | 32 px | 1,28 |
| `codice` in una cella | **grassetto** | *corsivo* | 12.345,67 |

Una tabella senza allineamenti e con molte colonne, che in una colonna stretta deve scorrere di lato:

| A | B | C | D | E | F | G |
| --- | --- | --- | --- | --- | --- | --- |
| uno | due | tre | quattro | cinque | sei | sette |
| alfa | beta | gamma | delta | epsilon | zeta | eta |

## Citazioni

> Una citazione di una riga.

> Una citazione più lunga, che va a capo, con **grassetto** e `codice` dentro.
>
> Un secondo paragrafo nella stessa citazione.
>
> > Una citazione dentro la citazione.
>
> - e un elenco
> - dentro la citazione

## Codice

```ts
// TypeScript: una funzione con tipi, stringhe e un commento.
export function rowsOf(items: Item[], turns: Map<string, Turn>): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  for (const item of items) {
    if (item.kind === "user") rows.push({ type: "user", id: item.id });
  }
  return rows;
}
```

```rust
// Rust: lo stesso, dall'altra parte.
pub fn rows_of(items: &[Item]) -> Vec<Row> {
    items.iter().filter(|i| i.kind == Kind::User).map(|i| Row::User(i.id.clone())).collect()
}
```

```python
def righe(items):
    """Una riga per messaggio, come nel timeline."""
    return [i["id"] for i in items if i["kind"] == "user"]
```

```bash
pnpm build && env -u ELECTRON_RUN_AS_NODE node_modules/.bin/electron scripts/shell/timeline-reference.mjs --only corpus-markdown
```

```json
{ "row": 3, "role": "md.paragraph", "bounds": [16, 412, 728, 90], "lines": 3 }
```

```diff
- const width = 760;
+ const width = Math.min(760, column.width - 32);
```

```
Un blocco senza linguaggio: testo preformattato, spazi    conservati,
e una riga molto lunga che non va a capo ma scorre di lato dentro il proprio riquadro, come fanno i blocchi di codice quando la colonna è stretta.
```

## Testo in linea

Un collegamento automatico: https://www.example.com/percorso/della/pagina?con=parametri&e=altro. Uno tra parentesi angolari: <https://example.org/docs>. Un indirizzo che GFM riconosce da solo: www.example.net. Un indirizzo email: persona@example.com.

L'HTML scritto nel testo resta testo: <div class="box">non è un div</div>, e così &lt;span&gt; scritto con le entità, &amp; e &copy;. Un asterisco con la barra: \*non corsivo\*, e un \`backtick\` letterale.

Una riga finisce qui con due spazi  
e questa è la riga dopo un a capo forzato. Questa invece finisce con una barra\
e anche questa va a capo. Un a capo semplice
nel sorgente invece non va a capo: le due righe restano un paragrafo solo.

Una nota a piè di pagina[^nota] e una riga orizzontale qui sotto.

---

## L'ultimo paragrafo

Quando tutto questo è disegnato allo stesso modo dal web e dal nativo, alla stessa larghezza, con le stesse righe che vanno a capo sulle stesse parole, il timeline nativo può prendere il posto di quello web senza che nessuno se ne accorga.

[^nota]: Il testo della nota, in fondo alla risposta.
