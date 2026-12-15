// Two fonts as CoreText draws them, compared: every glyph's outline and advance, and where
// the glyphs of a line of text fall. It is how the shell's fonts (scripts/shell/fonts.mjs)
// are checked against the variable font they come from:
//
//   swift scripts/shell/compare-fonts.swift \
//     apps/renderer/src/fonts/inter-latin-opsz-normal.woff2 wght=600,opsz=17 \
//     apps/shell/assets/fonts/Inter-SemiBold.woff2 opsz=17
//
// A variation is "tag=value,…", or "-" for the font as it loads. Units are the font's (2048
// to the em); an instance is right when outlines and advances are within a unit or two.
import Foundation
import CoreText
import CoreGraphics

func tag(_ s: String) -> Int { s.utf8.reduce(0) { $0 << 8 | Int($1) } }
func load(_ path: String, _ variation: String, size: CGFloat) -> CTFont {
  let data = try! Data(contentsOf: URL(fileURLWithPath: path))
  let cg = CGFont(CGDataProvider(data: data as CFData)!)!
  let base = CTFontCreateWithGraphicsFont(cg, size, nil, nil)
  if variation == "-" { return base }
  var axes: [NSNumber: NSNumber] = [:]
  for part in variation.split(separator: ",") {
    let kv = part.split(separator: "=")
    axes[NSNumber(value: tag(String(kv[0])))] = NSNumber(value: Double(kv[1])!)
  }
  let desc = CTFontDescriptorCreateWithAttributes([kCTFontVariationAttribute: axes] as CFDictionary)
  return CTFontCreateCopyWithAttributes(base, size, nil, desc)
}
func points(_ font: CTFont, _ g: CGGlyph) -> [CGPoint] {
  guard let path = CTFontCreatePathForGlyph(font, g, nil) else { return [] }
  var out: [CGPoint] = []
  path.applyWithBlock { e in
    let n: Int
    switch e.pointee.type {
    case .moveToPoint, .addLineToPoint: n = 1
    case .addQuadCurveToPoint: n = 2
    case .addCurveToPoint: n = 3
    default: n = 0
    }
    for i in 0..<n { out.append(e.pointee.points[i]) }
  }
  return out
}
let args = CommandLine.arguments
let upm = CGFloat(2048)
let a = load(args[1], args[2], size: upm), b = load(args[3], args[4], size: upm)
let count = min(CTFontGetGlyphCount(a), CTFontGetGlyphCount(b))
var worstPoint = 0.0, worstGlyph = -1, worstAdvance = 0.0, worstAdvanceGlyph = -1, shapeMismatch = 0
for i in 0..<count {
  var g = CGGlyph(i)
  let pa = points(a, g), pb = points(b, g)
  if pa.count != pb.count { shapeMismatch += 1; continue }
  for (p, q) in zip(pa, pb) {
    let d = max(abs(p.x - q.x), abs(p.y - q.y))
    if d > worstPoint { worstPoint = d; worstGlyph = i }
  }
  var adA = CGSize.zero, adB = CGSize.zero
  CTFontGetAdvancesForGlyphs(a, .horizontal, &g, &adA, 1)
  CTFontGetAdvancesForGlyphs(b, .horizontal, &g, &adB, 1)
  let d = abs(adA.width - adB.width)
  if d > worstAdvance { worstAdvance = d; worstAdvanceGlyph = i }
}
print(String(format: "glyphs %d  outline: worst %.2f units (glyph %d), %d differ in shape  advance: worst %.2f units (glyph %d)",
  count, worstPoint, worstGlyph, shapeMismatch, worstAdvance, worstAdvanceGlyph))
let text = args.count > 5 ? args[5] : "Cadrega: AVATAR Wave, To Ty Yo. «Chat» 12:30 — fi ff 1/2 →"
func line(_ f: CTFont) -> [CGFloat] {
  let s = CFAttributedStringCreate(nil, text as CFString, [kCTFontAttributeName: f] as CFDictionary)!
  let l = CTLineCreateWithAttributedString(s)
  var xs: [CGFloat] = []
  for run in CTLineGetGlyphRuns(l) as! [CTRun] {
    var pos = [CGPoint](repeating: .zero, count: CTRunGetGlyphCount(run))
    CTRunGetPositions(run, CFRange(location: 0, length: 0), &pos)
    xs += pos.map { $0.x }
  }
  xs.append(CGFloat(CTLineGetTypographicBounds(l, nil, nil, nil)))
  return xs
}
let la = line(a), lb = line(b)
let worstLine = zip(la, lb).map { abs($0 - $1) }.max() ?? -1
print(String(format: "line of %d glyphs: worst position %.2f units, widths %.1f / %.1f", la.count - 1, worstLine, la.last!, lb.last!))
