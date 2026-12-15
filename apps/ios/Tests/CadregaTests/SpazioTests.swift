import Foundation
import Testing
@testable import Cadrega

/// Spazio's pages: what the core answers, the blocks as the reader draws them, Markdown both
/// ways, and the ops an edit sends.
@Suite("Spazio pages")
struct SpazioTests {
    static let page = """
    {"id":"pg1","title":"Lancio","blocks":[
      {"id":"a","type":"h2","text":"Prima"},
      {"id":"b","type":"todo","text":"Fatto","checked":true,"by":{"kind":"agent","conversationId":"c1"}},
      {"id":"c","type":"todo","text":"Da fare"},
      {"id":"d","type":"numbered","text":"uno"},
      {"id":"e","type":"numbered","text":"due"},
      {"id":"f","type":"text","text":"in mezzo"},
      {"id":"g","type":"numbered","text":"di nuovo uno"},
      {"id":"h","type":"code","text":"let x = 1","language":"swift"},
      {"id":"i","type":"table","text":"","rows":[["A","B"],["1","2"]]},
      {"id":"j","type":"instructions","text":"Per l'agente"},
      {"id":"k","type":"image","text":"Didascalia","images":[{"id":"att-1","kind":"attachment","width":800,"height":600},{"id":"out-2","kind":"output"}],"generationId":""},
      {"id":"l","type":"file","text":"","file":{"id":"f1","name":"note.pdf","size":2048,"type":"application/pdf"}},
      {"id":"m","type":"subpage","text":"","pageId":"pg2"},
      {"id":"n","type":"qualcosa-di-nuovo","text":"resta leggibile"},
      {"type":"text","text":"senza id: scartato"}
    ],"createdAt":10,"updatedAt":20,"createdBy":{"kind":"user"},"updatedBy":{"kind":"agent"},
     "pinned":true,"project":"/w/app","tags":["lancio","3.5"],"color":"blue","conversationId":"c1","revision":7}
    """

    func decode<T: Decodable>(_ json: String, as type: T.Type = T.self) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test func aPageReadsWithEveryKindOfBlockAndWithoutTheOnesThatDoNotRead() throws {
        let page: SpazioPage = try decode(Self.page)
        #expect(page.blocks.map(\.id) == ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n"])
        #expect(page.title == "Lancio" && page.revision == 7 && page.pinned && page.color == "blue")
        #expect(page.projectName == "app" && page.tags == ["lancio", "3.5"] && page.updatedByAgent)
        #expect(page.blocks[0].type.headingLevel == 2)
        #expect(page.blocks[1].checked && page.blocks[1].byAgent)
        #expect(!page.blocks[2].checked && !page.blocks[2].byAgent)
        #expect(page.blocks[7].language == "swift")
        #expect(page.blocks[8].rows == [["A", "B"], ["1", "2"]])
        #expect(page.blocks[9].type == .instructions)
        #expect(page.blocks[10].images.map(\.id) == ["att-1", "out-2"] && !page.blocks[10].generating)
        #expect(page.blocks[11].file?.name == "note.pdf")
        #expect(page.blocks[12].pageID == "pg2")
        // A kind this app does not know stays a block, drawn as text.
        #expect(page.blocks[13].type.rawValue == "qualcosa-di-nuovo" && page.blocks[13].type.headingLevel == nil)
        #expect(page.todoProgress.done == 1 && page.todoProgress.total == 2)
    }

    @Test func aSummaryReadsItsCardAndAPageMakesItsOwn() throws {
        let summary: SpazioPageSummary = try decode(#"{"id":"pg1","title":"","updatedAt":20,"updatedBy":{"kind":"user"},"project":"/w/sito","tags":["a"],"color":"orange","parentId":"pg0","revision":3,"blocks":12,"preview":[{"type":"text","text":" Prima riga "},{"type":"todo","text":"Seconda","checked":true},{"type":"divider","text":""}]}"#)
        #expect(summary.displayTitle == "Senza titolo")
        #expect(summary.previewText == "Prima riga · Seconda")
        #expect(summary.blockCount == 12 && summary.parentID == "pg0" && summary.color == "orange" && !summary.updatedByAgent)
        let made = try decode(Self.page, as: SpazioPage.self).summary
        #expect(made.id == "pg1" && made.blockCount == 14 && made.pinned && made.preview.count == 4)
        #expect(SpazioDocument.matches(made, words: ["lancio", "prima"]))
        #expect(!SpazioDocument.matches(made, words: ["assente"]))
    }

    @Test func numberedListsCountAndListItemsStayClose() throws {
        let rows = SpazioDocument.rows(try decode(Self.page, as: SpazioPage.self).blocks)
        #expect(rows.map(\.ordinal) == [nil, nil, nil, 1, 2, nil, 1, nil, nil, nil, nil, nil, nil, nil])
        // The second item of a run of list items sits close to the first; anything else starts anew.
        #expect(rows.prefix(7).map(\.startsGroup) == [true, true, false, false, false, true, true])
    }

    @Test func markdownBecomesBlocksAsTheCoreReadsIt() {
        let blocks = SpazioDocument.blocks(fromMarkdown: """
        # Titolo
        Un paragrafo
        su due righe.

        - punto
        * altro punto
        - [ ] da fare
        - [x] fatta
        1. primo
        2) secondo
        > citazione
        > che continua
        ---
        ```swift
        let x = 1
        ```
        :::evidenza
        In evidenza
        :::
        :::istruzioni
        Per l'agente
        :::
        ::: prompt
        Esegui questo
        :::
        | A | B \\| C |
        | --- | --- |
        | 1 | 2 |
        [Altra pagina](spazio:page/pg_2-x)
        """)
        #expect(blocks.map(\.type.rawValue) == ["h1", "text", "bullet", "bullet", "todo", "todo", "numbered", "numbered", "quote", "divider", "code", "highlight", "instructions", "prompt", "table", "link"])
        #expect(blocks[0].text == "Titolo")
        #expect(blocks[1].text == "Un paragrafo\nsu due righe.")
        #expect(blocks[4].checked == false && blocks[5].checked == true && blocks[5].text == "fatta")
        #expect(blocks[7].text == "secondo")
        #expect(blocks[8].text == "citazione\nche continua")
        #expect(blocks[10].language == "swift" && blocks[10].text == "let x = 1")
        #expect(blocks[11].text == "In evidenza" && blocks[13].text == "Esegui questo")
        #expect(blocks[14].rows == [["A", "B | C"], ["1", "2"]])
        #expect(blocks[15].pageID == "pg_2-x" && blocks[15].text == "Altra pagina")
        // A fence still open runs to the end; an unknown fence is plain text.
        #expect(SpazioDocument.blocks(fromMarkdown: "```\nuno\ndue").map(\.text) == ["uno\ndue"])
        #expect(SpazioDocument.blocks(fromMarkdown: ":::nota\nx\n:::").map(\.type) == [.text])
        #expect(SpazioDocument.blocks(fromMarkdown: "  \n\n").isEmpty)
    }

    @Test func blocksBecomeTheMarkdownTheCoreWritesAndReadBack() throws {
        let page: SpazioPage = try decode(Self.page)
        let markdown = SpazioDocument.markdown(page.blocks) { $0 == "pg2" ? "Note" : nil }
        #expect(markdown.contains("## Prima\n\n- [x] Fatto\n- [ ] Da fare\n1. uno\n2. due\n\nin mezzo\n\n1. di nuovo uno"))
        #expect(markdown.contains("```swift\nlet x = 1\n```"))
        #expect(markdown.contains("| A | B |\n| --- | --- |\n| 1 | 2 |"))
        #expect(markdown.contains(":::istruzioni\nPer l'agente\n:::"))
        #expect(markdown.contains("![Didascalia](cadrega:attachment/att-1) ![Didascalia](cadrega:output/out-2)"))
        #expect(markdown.contains("[note.pdf](cadrega:file/f1?size=2048&type=application%2Fpdf)"))
        #expect(markdown.contains("[Note](spazio:page/pg2)"))
        // What Markdown has a word for comes back as the same kinds, in order.
        let simple = [SpazioBlock(id: "1", type: .h3, text: "T"), SpazioBlock(id: "2", type: .todo, text: "x", checked: true), SpazioBlock(id: "3", type: .quote, text: "a\nb"),
                      SpazioBlock(id: "4", type: .highlight, text: "e"), SpazioBlock(id: "5", type: .table, rows: [["a|b", "c"], ["1", ""]]), SpazioBlock(id: "6", type: .divider)]
        let back = SpazioDocument.blocks(fromMarkdown: SpazioDocument.markdown(simple))
        #expect(back.map(\.type) == simple.map(\.type))
        #expect(back[1].checked == true && back[2].text == "a\nb" && back[4].rows == [["a|b", "c"], ["1", ""]])
    }

    @Test func anEditGoesAsTheCoreReadsItAndShowsHereAtOnce() throws {
        #expect(SpazioOp.update(id: "b", checked: false).json == ["op": "update", "id": "b", "checked": false])
        #expect(SpazioOp.update(id: "b", text: "nuovo").json == ["op": "update", "id": "b", "text": "nuovo"])
        #expect(SpazioOp.insert(after: SpazioOp.end, blocks: [SpazioBlockInput(type: .todo, text: "x", checked: false)]).json
            == ["op": "insert", "after": "end", "blocks": [["type": "todo", "text": "x", "checked": false]]])
        #expect(SpazioOp.insert(after: nil, blocks: [SpazioBlockInput(text: "primo")]).json == ["op": "insert", "blocks": [["type": "text", "text": "primo"]]])
        #expect(SpazioOp.delete(id: "c").json == ["op": "delete", "id": "c"])
        #expect(SpazioOp.title("Nuovo").json == ["op": "title", "title": "Nuovo"])
        #expect(SpazioOp.color(nil).json == ["op": "color", "color": nil])
        #expect(SpazioOp.tags(["a", "b"]).json == ["op": "tags", "tags": ["a", "b"]])

        let page: SpazioPage = try decode(Self.page)
        #expect(page.applying(.update(id: "c", checked: true)).todoProgress.done == 2)
        // A tick is kept only on a checklist item, as on the core.
        #expect(page.applying(.update(id: "f", checked: true)).blocks[5].checked == false)
        #expect(page.applying(.update(id: "f", text: "altro")).blocks[5].text == "altro")
        #expect(page.applying(.delete(id: "a")).blocks.count == 13)
        #expect(page.applying(.title("Rinominata")).title == "Rinominata")
        #expect(page.applying(.color("green")).color == "green")
        // An insert waits for the core's ids.
        #expect(page.applying(.insert(after: SpazioOp.end, blocks: [SpazioBlockInput(text: "x")])) == page)
    }

    @Test func aQuickNoteBecomesTheBlocksOfItsKind() {
        #expect(QuickKind.blocks("- [ ] uno\n# due", kind: .text).map(\.type) == [.todo, .h1])
        #expect(QuickKind.blocks(" comprare il latte \n\n chiamare ", kind: .todo) == [SpazioBlockInput(type: .todo, text: "comprare il latte", checked: false), SpazioBlockInput(type: .todo, text: "chiamare", checked: false)])
        #expect(QuickKind.blocks("a\nb", kind: .bullet).map(\.text) == ["a", "b"])
        #expect(QuickKind.blocks("su\ndue righe", kind: .highlight) == [SpazioBlockInput(type: .highlight, text: "su\ndue righe")])
        #expect(QuickKind.blocks("   ", kind: .text).isEmpty)
    }

    @MainActor
    @Test func aSamplePageTicksAndGrowsAndIsMadeHere() async throws {
        let hub = ComputerHub.preview()
        let pro = try #require(hub.computer("demo-macbook-pro"))
        let page = try #require(try await pro.page("page-lancio"))
        let todo = try #require(page.blocks.first { $0.type == .todo && !$0.checked })
        let ticked = try await pro.editPage(page.id, ops: [.update(id: todo.id, checked: true)])
        #expect(ticked.todoProgress.done == page.todoProgress.done + 1)
        #expect(ticked.revision == page.revision + 1)
        #expect(pro.pageRevisions[page.id] == ticked.revision)
        let grown = try await pro.editPage(page.id, ops: [.insert(after: SpazioOp.end, blocks: QuickKind.blocks("Una nota dal telefono", kind: .text))])
        #expect(grown.blocks.last?.text == "Una nota dal telefono")
        #expect(grown.blocks.count == page.blocks.count + 1)

        let made = try await pro.createPage(title: "Dal telefono", blocks: SpazioDocument.blocks(fromMarkdown: "- [ ] prima cosa"), project: nil)
        #expect(pro.spazioPages.first?.id == made.id)
        #expect(try await pro.page(made.id)?.blocks.first?.type == .todo)
        try await pro.trashPage(made.id)
        #expect(!pro.spazioPages.contains { $0.id == made.id })
        #expect(try await pro.page(made.id) == nil)
    }
}
