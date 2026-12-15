Il blocco di codice non ha colori, ed è scritto nel carattere a spaziatura fissa:

```ts
export function streamingBlocks(text: string): StreamingBlock[] {
  const blocks: StreamingBlock[] = [];
  // A very long comment line that does not wrap but scrolls sideways inside its box, as pre does on the web.
  return blocks;
}
```

~~~
plain fence with tildes
	and a tab
~~~

    indented code block

| Ruolo | Sinistra | Centro | Destra |
| :--- | :--- | :---: | ---: |
| Prosa | 18 px | 30 px | 1,00 |
| Titolo di secondo livello, con una cella abbastanza lunga da andare a capo | 23 px | 32 px | 1,28 |
| `codice` in una cella | **grassetto** | *corsivo* | 12.345,67 |

| A | B |
| --- | --- |
| uno | due |

HTML scritto nel testo resta testo: <div class="x">ciao</div> e <br> e &lt;tag&gt; e &amp; e &copy;.

<details>
<summary>Un blocco HTML</summary>
non diventa HTML.
</details>

Un `codice in linea` e **`codice in grassetto`** e [`codice in un link`](https://example.com).
