// Only reads the PNG of a scene window. Vision's coordinates start at the bottom left.
import Foundation
import Vision

let request = VNRecognizeTextRequest()
request.recognitionLanguages = ["it-IT", "en-US"]
request.regionOfInterest = CGRect(x: 0.26, y: 0, width: 0.74, height: 0.085)
let image = URL(fileURLWithPath: CommandLine.arguments[1])
try VNImageRequestHandler(url: image, options: [:]).perform([request])
for result in request.results ?? [] {
    if let text = result.topCandidates(1).first {
        print(text.string)
    }
}
