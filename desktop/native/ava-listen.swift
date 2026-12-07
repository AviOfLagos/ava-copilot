// ava-listen: his words written down by the Mac itself (docs/desktop-voice.md, V5).
//
// Apple's on-device SpeechTranscriber (macOS 26): measured the most accurate and the fastest of the recognisers the
// app could use, it needs no download of Ava's own and the audio never leaves this Mac. The app's main process runs
// this once per thing he said:
//
//   ava-listen check <locale>         → {"supported":true,"installed":true}
//   ava-listen transcribe <locale>    ← 16 kHz mono little-endian float32 samples on stdin
//                                     → {"text":"…"}
//
// It never downloads a language by itself: a language macOS does not have yet is reported, and the app uses its own
// model instead.
import AVFoundation
import Foundation
import Speech

struct Failure: Error { let message: String }

func reply(_ object: [String: Any]) {
  let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
}

func locale(_ tag: String) async -> Locale? {
  await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: tag))
}

func installed(_ wanted: Locale) async -> Bool {
  let have = await SpeechTranscriber.installedLocales
  return have.contains { $0.identifier(.bcp47) == wanted.identifier(.bcp47) }
}

func transcribe(_ wanted: Locale, samples: Data) async throws -> String {
  guard samples.count >= 4, samples.count % 4 == 0 else { return "" }
  let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
  let frames = AVAudioFrameCount(samples.count / 4)
  guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else {
    throw Failure(message: "no buffer")
  }
  buffer.frameLength = frames
  samples.withUnsafeBytes { raw in
    _ = memcpy(buffer.floatChannelData![0], raw.baseAddress!, samples.count)
  }
  // The recording goes through a private file (owner-only from the start) for as long as it takes to read it, then is
  // deleted; one left by a helper that was stopped mid-way is swept on the next start
  umask(0o077)
  sweepStale()
  let file = FileManager.default.temporaryDirectory.appendingPathComponent("ava-listen-\(UUID().uuidString).caf")
  defer { try? FileManager.default.removeItem(at: file) }
  do {
    let out = try AVAudioFile(
      forWriting: file, settings: format.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    try out.write(from: buffer)
  }
  try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
  let transcriber = SpeechTranscriber(locale: wanted, preset: .transcription)
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  let collect = Task { () -> String in
    var text = ""
    for try await result in transcriber.results where result.isFinal {
      text += String(result.text.characters)
    }
    return text
  }
  try await analyzer.start(inputAudioFile: try AVAudioFile(forReading: file), finishAfterFile: true)
  return try await collect.value.trimmingCharacters(in: .whitespacesAndNewlines)
}

/// Removes recordings older than two minutes that a stopped or crashed helper could not delete itself.
func sweepStale() {
  let dir = FileManager.default.temporaryDirectory
  guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return }
  let cutoff = Date().addingTimeInterval(-120)
  for name in names where name.hasPrefix("ava-listen-") && name.hasSuffix(".caf") {
    let path = dir.appendingPathComponent(name)
    let made = (try? FileManager.default.attributesOfItem(atPath: path.path)[.modificationDate]) as? Date
    if let made, made < cutoff { try? FileManager.default.removeItem(at: path) }
  }
}

@main
struct AvaListen {
  static func main() async {
    let args = CommandLine.arguments
    guard args.count == 3, ["check", "transcribe"].contains(args[1]), args[2].count <= 20 else {
      reply(["error": "usage: ava-listen check|transcribe <locale>"])
      exit(2)
    }
    let check = args[1] == "check"
    guard let wanted = await locale(args[2]) else {
      reply(check ? ["supported": false, "installed": false] : ["error": "That language is not supported."])
      exit(check ? 0 : 3)
    }
    let ready = await installed(wanted)
    if check {
      reply(["supported": true, "installed": ready])
      exit(0)
    }
    guard ready else {
      reply(["error": "macOS does not have that language's speech model yet."])
      exit(3)
    }
    do {
      // One utterance, a minute at most: 3.84 MB
      let samples = FileHandle.standardInput.readDataToEndOfFile().prefix(16_000 * 60 * 4)
      reply(["text": try await transcribe(wanted, samples: Data(samples))])
    } catch {
      reply(["error": "The Mac could not write that down."])
      exit(1)
    }
  }
}
