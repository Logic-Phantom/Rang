// 맥용 랭(D-94): 메뉴 막대에서 "랭아"를 듣고, 할 일은 brain.mjs 에 묻고, 답을 소리로 읽는다.
// 소리는 이 맥 안에서만 글자로 바꾼다(requiresOnDeviceRecognition). 녹음을 저장하거나 보내지 않는다.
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

final class App: NSObject, NSApplicationDelegate, AVSpeechSynthesizerDelegate {
  private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private let brain = Brain()
  private let engine = AVAudioEngine()
  private let voice = AVSpeechSynthesizer()
  private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ko-KR"))
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var round = 0
  private var text = ""
  private var command = ""
  private var awake = false
  private var busy = false
  private var paused = false
  private var timer: Timer?
  private var renew: Timer?
  private var note = ""

  private var wanted: Bool {
    get { UserDefaults.standard.object(forKey: "listen") as? Bool ?? true }
    set { UserDefaults.standard.set(newValue, forKey: "listen") }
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
    SFSpeechRecognizer.requestAuthorization { s in
      AVCaptureDevice.requestAccess(for: .audio) { mic in
        DispatchQueue.main.async {
          if s != .authorized || !mic { self.fail("시스템 설정 → 개인정보 보호에서 마이크와 음성 인식을 허용해 주세요.") } else { self.listen() }
        }
      }
    }
  }

  // ---------------- 듣기 ----------------
  private func stop() {
    round += 1
    timer?.invalidate()
    renew?.invalidate()
    task?.cancel()
    request?.endAudio()
    task = nil
    request = nil
    if engine.isRunning { engine.stop() }
    engine.inputNode.removeTap(onBus: 0)
  }
  private func restart(after s: Double) {
    stop()
    let r = round
    DispatchQueue.main.asyncAfter(deadline: .now() + s) { if r == self.round { self.listen() } }
  }
  private func listen() {
    stop()
    awake = false
    text = ""
    command = ""
    draw()
    guard wanted, !busy, !paused, let recognizer else { return }
    guard recognizer.supportsOnDeviceRecognition else { return fail("이 맥은 한국어를 기기 안에서 받아 적지 못합니다.") }
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.requiresOnDeviceRecognition = true
    req.shouldReportPartialResults = true
    req.contextualStrings = ["랭", "랭아", "랭아 유튜브 열어줘", "랭아 파일 찾아줘"]
    request = req
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0 else { return fail("마이크를 찾지 못했습니다.") }
    engine.inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { buf, _ in req.append(buf) }
    do { try engine.start() } catch { return fail("마이크를 켜지 못했습니다.") }
    note = ""
    draw()
    let r = round
    task = recognizer.recognitionTask(with: req) { result, error in
      DispatchQueue.main.async {
        guard r == self.round else { return }
        if let result { self.got(result.bestTranscription.formattedString) }
        if error != nil || result?.isFinal == true {
          // 조용하면 인식기가 스스로 끝난다. 듣던 말이 있으면 그대로 실행한다
          if self.awake, !self.command.isEmpty { self.run() } else { self.restart(after: 0.3) }
        }
      }
    }
    renewLater()
  }
  /** 오래 이어진 받아쓰기는 느려지고, 앞에 다른 말이 쌓이면 호출어가 맨 앞이 아니게 된다 → 새로 시작 */
  private func renewLater() {
    renew?.invalidate()
    renew = Timer.scheduledTimer(withTimeInterval: 50, repeats: false) { [weak self] _ in
      guard let self else { return }
      if self.awake { self.renewLater() } else { self.restart(after: 0) }
    }
  }
  private func got(_ t: String) {
    guard !t.isEmpty, t != text else { return }
    text = t
    let r = round
    brain.ask(["op": "heard", "text": t, "awake": awake]) { o in
      guard r == self.round, t == self.text else { return }
      if o["wake"] as? Bool == true {
        if !self.awake {
          self.awake = true
          NSSound(named: "Tink")?.play()
          self.draw()
        }
        self.command = o["command"] as? String ?? ""
        self.after(Double(o["quiet"] as? Int ?? 2000) / 1000) { self.command.isEmpty ? self.restart(after: 0) : self.run() }
      } else {
        self.after(1.0) { self.restart(after: 0) }
      }
    }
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
    item.button?.toolTip = !note.isEmpty ? note : awake ? "말하세요" : on ? "“랭아”라고 부르세요" : "듣지 않음"
    let menu = NSMenu()
    menu.addItem(withTitle: !note.isEmpty ? note : on ? "“랭아, 유튜브 열어줘”라고 말하세요" : "듣지 않고 있습니다", action: nil, keyEquivalent: "")
    menu.addItem(.separator())
    let l = menu.addItem(withTitle: "“랭아” 듣기", action: #selector(toggle), keyEquivalent: "")
    l.state = wanted ? .on : .off
    let s = menu.addItem(withTitle: "로그인할 때 켜기", action: #selector(toggleLogin), keyEquivalent: "")
    s.state = SMAppService.mainApp.status == .enabled ? .on : .off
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
  @objc private func toggleLogin() {
    let m = SMAppService.mainApp
    if m.status == .enabled { try? m.unregister() } else { try? m.register() }
    draw()
  }
  @objc private func openRang() { NSWorkspace.shared.open(URL(string: "https://rang.dlacoaud96.workers.dev")!) }
  @objc private func quit() { NSApp.terminate(nil) }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
