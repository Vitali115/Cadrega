import Testing
@testable import Cadrega

@Suite("Markdown")
struct MarkdownTests {
    @Test func blocksOfAnAgentsMessage() {
        let blocks = Markdown.parse("""
        # Titolo
        Un paragrafo con **grassetto**
        che continua.

        - uno
        - [x] fatto
          continua
        1. primo
        2) secondo

        > citazione
        > su due righe

        ---
        | A | B |
        |---|:-:|
        | 1 | 2 |

        ```swift
        let x = 1
        ```
        """)
        #expect(blocks == [
            .heading(level: 1, text: "Titolo"),
            .paragraph("Un paragrafo con **grassetto**\nche continua."),
            .list(items: [
                .init(text: "uno", ordinal: nil, checked: nil, depth: 0),
                .init(text: "fatto continua", ordinal: nil, checked: true, depth: 0),
                .init(text: "primo", ordinal: 1, checked: nil, depth: 0),
                .init(text: "secondo", ordinal: 2, checked: nil, depth: 0),
            ]),
            .quote("citazione\nsu due righe"),
            .rule,
            .table(header: ["A", "B"], rows: [["1", "2"]]),
            .code(language: "swift", code: "let x = 1", closed: true),
        ])
    }

    @Test func aFenceStillOpenWhileStreamingRunsToTheEnd() {
        #expect(Markdown.parse("Ecco:\n```bash\nls -la\npwd") == [.paragraph("Ecco:"), .code(language: "bash", code: "ls -la\npwd", closed: false)])
    }

    @Test func whatLooksLikeAMarkButIsNot() {
        #expect(Markdown.parse("#hashtag") == [.paragraph("#hashtag")])
        #expect(Markdown.parse("-trattino") == [.paragraph("-trattino")])
        #expect(Markdown.parse("2024. anno") == [.list(items: [.init(text: "anno", ordinal: 2024, checked: nil, depth: 0)])])
        #expect(Markdown.parse("") == [])
    }
}
