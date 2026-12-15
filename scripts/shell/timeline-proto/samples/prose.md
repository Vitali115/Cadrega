Ho letto `Transcript.tsx` e `WorkLog.tsx`: le righe del timeline nascono da `buildRows`, che raggruppa gli elementi di un turno in un'unica riga di lavoro. La prosa dell'assistente passa per `MarkdownContent`, che usa **react-markdown** con *remark-gfm*; nient'altro la tocca, tranne `useSmoothText` mentre il testo arriva.

The short version: the web timeline is one virtualized list, each row measured after it renders, and the native one would have to lay out the same text with the same breaks, or the rows would jump when the two are swapped. That is why the [line-break agreement](https://example.com/agreement "Agreement") matters more than anything else in this prototype — more than colours, more than radii, more than the exact grey of a border.

Una riga che va a capo da sola  
perché finisce con due spazi, e un'altra che va a capo con la barra rovesciata\
e una terza che continua
sulla riga successiva senza andare a capo, perché un a capo singolo in Markdown è soltanto uno spazio.

Le parole lunghe come `packages/client/src/streaming-markdown.ts` o https://github.com/pulldown-cmark/pulldown-cmark/blob/master/pulldown-cmark/src/lib.rs non hanno dove spezzarsi, e il browser le lascia uscire dal margine piuttosto che tagliarle a metà.

**Grassetto con *corsivo* dentro**, ~~barrato~~, ***entrambi***, e un collegamento a un file locale: [MarkdownContent.tsx](/Users/demo/Documents/Cadrega-3/apps/renderer/src/MarkdownContent.tsx#L12). Numeri: 1.234,56 €, 3½ ore, 12:45, 50 %, «virgolette basse» e “alte”, l’apostrofo tipografico — e una lineetta.
