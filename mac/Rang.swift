// 맥용 랭(D-94): 메뉴 막대에서 "랭아"를 듣고, 할 일은 brain.mjs 에 묻고, 답을 소리로 읽는다.
// 소리는 이 맥 안에서만 글자로 바꾼다(SpeechTranscriber, macOS 26+). 녹음을 저장하거나 보내지 않는다.
import AppKit
import AVFoundation
import ServiceManagement
import Speech

final class Brain {
  private let process = Process()
  private let input = Pipe()
  private let output = Pipe()
  private var waiting: [Int: ([String: Any]) -> Void] = [:]
  private var next = 0
  private var buffer = Data()
  var onExit: (() -> Void)?

  func start() throws {
    let res = Bundle.main.resourceURL!
    let node = try String(contentsOf: res.appendingPathComponent("node-path"), encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
    process.executableURL = URL(fileURLWithPath: node)
    process.arguments = [res.appendingPathComponent("brain.mjs").path]
    process.standardInput = input
    process.standardOutput = output
    output.fileHandleForReading.readabilityHandler = { [weak self] h in
      let d = h.availableData
      if d.isEmpty { h.readabilityHandler = nil; return }
      DispatchQueue.main.async { self?.take(d) }
    }
    process.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.onExit?() } }
    try process.run()
  }
  private func take(_ d: Data) {
    buffer.append(d)
    while let nl = buffer.firstIndex(of: 10) {
      let line = buffer.subdata(in: buffer.startIndex..<nl)
      buffer.removeSubrange(buffer.startIndex...nl)
      guard let o = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let id = o["id"] as? Int else { continue }
      waiting.removeValue(forKey: id)?(o)
    }
  }
  func ask(_ body: [String: Any], _ done: @escaping ([String: Any]) -> Void) {
    guard process.isRunning else { return }
    next += 1
    var b = body
    b["id"] = next
    waiting[next] = done
    guard var d = try? JSONSerialization.data(withJSONObject: b) else { return }
    d.append(10)
    try? input.fileHandleForWriting.write(contentsOf: d)
  }
}

/** 진단용: RANG_DEBUG 에 파일 경로를 주고 켰을 때만 소리 크기와 오류를 적는다. 들은 말은 적지 않는다 */
func debug(_ s: @autoclosure () -> String) {
  guard let p = ProcessInfo.processInfo.environment["RANG_DEBUG"] else { return }
  if !FileManager.default.fileExists(atPath: p) { FileManager.default.createFile(atPath: p, contents: nil) }
  guard let h = FileHandle(forWritingAtPath: p) else { return }
  h.seekToEndOfFile()
  h.write(Data("\(Date().timeIntervalSince1970) \(s())\n".utf8))
  try? h.close()
}

/** 말 한 마디의 소리를 글자로. 예전 인식기(SFSpeechRecognizer)는 한국어를 거의 놓쳐서 새것을 쓴다(D-95) */
enum Ear {
  static let ko = Locale(identifier: "ko-KR")
  static func ready() async -> Bool { await SpeechTranscriber.installedLocales.contains { $0.identifier(.bcp47) == "ko-KR" } }
  static func text(_ parts: [AVAudioPCMBuffer]) async throws -> String {
    let m = SpeechTranscriber(locale: ko, transcriptionOptions: [], reportingOptions: [], attributeOptions: [])
    guard let from = parts.first?.format, let to = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [m]), let conv = AVAudioConverter(from: from, to: to) else { return "" }
    var i = 0
    var inputs: [AnalyzerInput] = []
    while let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: 8192) {
      let st = conv.convert(to: out, error: nil) { _, status in
        if i < parts.count { status.pointee = .haveData; i += 1; return parts[i - 1] }
        status.pointee = .endOfStream
        return nil
      }
      if out.frameLength > 0 { inputs.append(AnalyzerInput(buffer: out)) }
      if st == .endOfStream || st == .error { break }
    }
    let analyzer = SpeechAnalyzer(modules: [m])
    let context = AnalysisContext()
    context.contextualStrings[.general] = ["랭", "랭아", "구글 드라이브", "깃허브", "지메일", "네이버", "유튜브"]
    try await analyzer.setContext(context)
    async let words: String = {
      var s = ""
      for try await r in m.results { s += String(r.text.characters) }
      return s
    }()
    let all = inputs
    let stream = AsyncStream<AnalyzerInput> { c in
      for x in all { c.yield(x) }
      c.finish()
    }
    if let last = try await analyzer.analyzeSequence(stream) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    return try await words.trimmingCharacters(in: .whitespacesAndNewlines)
  }
}

final class App: NSObject, NSApplicationDelegate, AVSpeechSynthesizerDelegate {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let brain = Brain()
  private let engine = AVAudioEngine()
  private let voice = AVSpeechSynthesizer()
  private var round = 0
  private var command = ""
  private var awake = false
  /** 이번에 말소리가 있었나, 지금 말까지 받아 적었나, 이어진 큰 소리 수, 주변 소음과 말의 크기 */
  private var spoke = false
  private var checked = false
  /** 말소리(앞 0.5초부터). 받아 적으면 버린다 */
  private var heard: [AVAudioPCMBuffer] = []
  private var loud = 0
  private var floor: Float = 0.01
  private var top: Float = 0
  private var lastLoud = Date()
  private var busy = false
  private var turn = 0
  private var paused = false
  private var timer: Timer?
  private var note = ""
  /** 부르는 말을 어떻게 받아 적었는지 메뉴에서 보려고 마지막 것만 든다. 파일로 남기지 않는다 */
  private var last = ""

  private var wanted: Bool {
    get { UserDefaults.standard.object(forKey: "listen") as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: "listen") }
  }

  /** "랭" 없이 "네이버 열어줘"만 말해도 열기 */
  private var direct: Bool {
    get { UserDefaults.standard.object(forKey: "direct") as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: "direct") }
  }

  func applicationDidFinishLaunching(_: Notification) {
    signal(SIGPIPE, SIG_IGN)
    voice.delegate = self
    brain.onExit = { [weak self] in self?.fail("랭의 판단 프로그램이 멈췄습니다. 앱을 다시 켜 주세요.") }
    do { try brain.start() } catch { fail("랭의 판단 프로그램을 켜지 못했습니다(node).") }
    // 처음 한 번만: 로그인할 때 켜기. 메뉴에서 끌 수 있다
    if !UserDefaults.standard.bool(forKey: "asked-login") {
      UserDefaults.standard.set(true, forKey: "asked-login")
      try? SMAppService.mainApp.register()
    }
    // 잠그거나 잠자면 듣지 않는다
    let lock = DistributedNotificationCenter.default()
    lock.addObserver(self, selector: #selector(pause), name: .init("com.apple.screenIsLocked"), object: nil)
    lock.addObserver(self, selector: #selector(resume), name: .init("com.apple.screenIsUnlocked"), object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(pause), name: NSWorkspace.willSleepNotification, object: nil)
    NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(resume), name: NSWorkspace.didWakeNotification, object: nil)
    // 이어폰을 꽂는 등 마이크가 바뀌면 다시 켠다
    NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in self?.restart(after: 0.5) }
    draw()
    AVCaptureDevice.requestAccess(for: .audio) { mic in
      Task { @MainActor in
        if !mic { self.fail("시스템 설정 → 개인정보 보호에서 마이크를 허용해 주세요.") }
        else if await !Ear.ready() { self.fail("시스템 설정 → 키보드 → 받아쓰기에서 한국어를 켜 주세요.") }
        else { self.listen() }
      }
    }
  }

  // ---------------- 듣기 ----------------
  private func stop() {
    round += 1
    timer?.invalidate()
    heard = []
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
  }
  private func restart(after s: Double, awake keep: Bool = false) {
    stop()
    let r = round
    DispatchQueue.main.asyncAfter(deadline: .now() + s) { if r == self.round { self.listen(awake: keep) } }
  }
  /** awake: "랭"을 들은 뒤 이어질 말을 기다린다 */
  private func listen(awake keep: Bool = false) {
    stop()
    awake = keep
    command = ""
    draw()
    guard wanted, !busy, !paused else { return }
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else { return fail("마이크를 찾지 못했습니다.") }
    let r = round
    engine.inputNode.installTap(onBus: 0, bufferSize: 4800, format: format) { buf, _ in
      guard let own = buf.copy() as? AVAudioPCMBuffer else { return }
      DispatchQueue.main.async { if r == self.round { self.sound(own) } }
    }
    do { try engine.start() } catch { return fail("마이크를 켜지 못했습니다.") }
    debug("listen \(format.sampleRate) \(format.channelCount)")
    note = ""
    fresh()
    draw()
  }
  /** 다음 말을 기다린다. 마이크는 켠 채로 둔다 */
  private func fresh() {
    timer?.invalidate()
    heard = []
    spoke = false
    checked = false
    loud = 0
    lastLoud = Date()
  }
  /** 소리로 말의 처음과 끝을 잡고, 끝나면 그 말만 받아 적는다 */
  private func sound(_ b: AVAudioPCMBuffer) {
    guard let ch = b.floatChannelData?[0], b.frameLength > 0 else { return }
    var sum: Float = 0
    for i in 0..<Int(b.frameLength) { sum += ch[i] * ch[i] }
    let rms = (sum / Float(b.frameLength)).squareRoot()
    floor = min(max(rms, 0.0005), floor * 1.01)
    // 잡음이 흔들리는 것을 말로 세지 않게, 방금 들은 말의 크기와도 견준다
    top = max(rms, top * 0.98)
    loud = rms > max(floor * 2.2, top * 0.2) ? loud + 1 : 0
    heard.append(b)
    if loud >= 2 {
      spoke = true
      lastLoud = Date()
      // 쉬었다가 이어 말했다 → 앞말과 붙여 다시 받아 적는다
      if checked { checked = false; timer?.invalidate() }
    }
    let still = Date().timeIntervalSince(lastLoud)
    if !spoke {
      if heard.count > 6 { heard.removeFirst() }
      if awake, still > 6 { awake = false; draw(); fresh() }
      return
    }
    // 노래나 텔레비전처럼 그치지 않는 소리는 버린다
    if heard.count > 200 { return fresh() }
    if !checked, still > 0.7 {
      checked = true
      write()
    }
  }
  private func write() {
    let r = round
    let parts = heard
    let t0 = Date()
    Task { @MainActor in
      let t = (try? await Ear.text(parts)) ?? ""
      debug("wrote \(parts.count) \(t.count) \(Date().timeIntervalSince(t0))")
      guard r == self.round, self.checked else { return }
      guard !t.isEmpty else { return self.fresh() }
      self.last = String(t.suffix(30))
      self.item.menu?.item(withTag: 7)?.title = "방금 들은 말: \(self.last)"
      self.brain.ask(["op": "heard", "text": t, "awake": self.awake]) { o in
        guard r == self.round, self.checked else { return }
        let c = o["command"] as? String ?? ""
        let wake = o["wake"] as? Bool == true
        if !c.isEmpty, wake || (self.direct && o["direct"] as? Bool == true) {
          // 할 말까지 들었으면 알림음을 내지 않는다. 그 소리를 말로 듣고 한 번 더 받아 적는다
          if wake, !self.awake { self.awake = true; self.draw() }
          self.command = c
          // "유튜브에서 …"처럼 덜 끝난 말이면 더 기다린다
          self.after(max(0, Double(o["quiet"] as? Int ?? 2000) / 1000 - 1.6)) { self.run() }
        } else if wake || o["maybe"] as? Bool == true {
          if !self.awake { self.wake() }
          self.fresh()
        } else { self.fresh() }
      }
    }
  }
  private func wake() {
    awake = true
    NSSound(named: "Tink")?.play()
    draw()
  }
  private func after(_ s: Double, _ f: @escaping () -> Void) {
    timer?.invalidate()
    timer = Timer.scheduledTimer(withTimeInterval: s, repeats: false) { _ in f() }
  }

  // ---------------- 하기 ----------------
  private func run() {
    let c = command
    busy = true
    stop()
    draw()
    brain.ask(["op": "run", "text": c]) { o in self.speak(o["say"] as? String ?? "") }
    // 답이 오지 않거나 다 읽었다는 알림이 빠져도 듣기가 영영 멈추지 않게
    turn += 1
    let n = turn
    DispatchQueue.main.asyncAfter(deadline: .now() + 30) { if self.busy, n == self.turn { self.voice.stopSpeaking(at: .immediate); self.done() } }
  }
  private func speak(_ s: String) {
    guard !s.isEmpty else { return done() }
    let u = AVSpeechUtterance(string: s)
    u.voice = AVSpeechSynthesisVoice(language: "ko-KR")
    voice.speak(u)
  }
  /** 내가 한 말을 다시 듣지 않게 다 읽은 뒤에 마이크를 켠다 */
  private func done() {
    busy = false
    restart(after: 0.3)
  }
  func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { DispatchQueue.main.async { self.done() } }
  func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) { DispatchQueue.main.async { self.done() } }

  @objc private func pause() { paused = true; stop(); draw() }
  @objc private func resume() { paused = false; restart(after: 1) }

  // ---------------- 메뉴 ----------------
  private func fail(_ s: String) { stop(); note = s; draw() }
  private func draw() {
    let on = wanted && !paused && note.isEmpty
    item.button?.title = busy ? "랭 ···" : awake ? "랭 ●" : on ? "랭" : "랭 ✕"
    item.button?.toolTip = !note.isEmpty ? note : awake ? "말하세요" : on ? "“랭” 하고 부르세요" : "듣지 않음"
    let menu = NSMenu()
    menu.addItem(withTitle: !note.isEmpty ? note : on ? "“랭, 유튜브 열어줘”라고 말하세요" : "듣지 않고 있습니다", action: nil, keyEquivalent: "")
    menu.addItem(withTitle: "방금 들은 말: \(last.isEmpty ? "없음" : last)", action: nil, keyEquivalent: "").tag = 7
    menu.addItem(.separator())
    let l = menu.addItem(withTitle: "“랭” 듣기", action: #selector(toggle), keyEquivalent: "")
    l.state = wanted ? .on : .off
    let q = menu.addItem(withTitle: "“랭” 없이도 열기", action: #selector(toggleDirect), keyEquivalent: "")
    q.state = direct ? .on : .off
    let s = menu.addItem(withTitle: "로그인할 때 켜기", action: #selector(toggleLogin), keyEquivalent: "")
    s.state = SMAppService.mainApp.status == .enabled ? .on : .off
    menu.addItem(withTitle: "내 주소 적어 두기", action: #selector(openMine), keyEquivalent: "")
    menu.addItem(withTitle: "랭 화면 열기", action: #selector(openRang), keyEquivalent: "")
    menu.addItem(.separator())
    menu.addItem(withTitle: "끝내기", action: #selector(quit), keyEquivalent: "q")
    for i in menu.items where i.action != nil { i.target = self }
    item.menu = menu
  }
  @objc private func toggle() {
    wanted.toggle()
    note = ""
    if wanted { listen() } else { stop(); awake = false; draw() }
  }
  @objc private func toggleDirect() {
    direct.toggle()
    draw()
  }
  @objc private func toggleLogin() {
    let m = SMAppService.mainApp
    if m.status == .enabled { try? m.unregister() } else { try? m.register() }
    draw()
  }
  /** "이름 = 주소"를 적는 파일. brain.ts 의 readMine 이 읽는다 */
  @objc private func openMine() {
    let f = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".rang/my-sites.txt")
    if !FileManager.default.fileExists(atPath: f.path) {
      try? FileManager.default.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true)
      try? """
      # 한 줄에 하나씩 "이름 = 주소"로 적고 저장하면 바로 쓸 수 있습니다. #으로 시작하는 줄은 무시합니다.
      # 블로그 = https://blog.naver.com/내아이디
      # 포트폴리오 = https://example.com
      # 회사 위키 = https://example.com/wiki
      # 구글 계정이 여러 개면 몇 번째 계정으로 열지 적습니다(브라우저에 로그인한 순서).
      # 구글 계정 = 1

      """.write(to: f, atomically: true, encoding: .utf8)
    }
    NSWorkspace.shared.open([f], withApplicationAt: URL(fileURLWithPath: "/System/Applications/TextEdit.app"), configuration: NSWorkspace.OpenConfiguration())
  }
  @objc private func openRang() { NSWorkspace.shared.open(URL(string: "https://rang.dlacoaud96.workers.dev")!) }
  @objc private func quit() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
