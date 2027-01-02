import Cocoa
import WebKit
import Carbon

final class AppDelegate: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, NSWindowDelegate {
    private final class ProbeDelegate: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }
    var window: NSWindow!
    var panel: NSPanel!
    var mainWeb: WKWebView!
    var quickWeb: WKWebView!
    var panelRelease: Timer?
    var status: NSStatusItem!
    var process: Process?
    var hotKey: EventHotKeyRef?
    var handler: EventHandlerRef?
    var serviceURL: URL!
    var accessToken = ""
    var activeBundle = ""
    let resources = Bundle.main.resourceURL!
    var root: URL {
        if let path = ProcessInfo.processInfo.environment["SKILLMANAGER_ROOT"] { return URL(fileURLWithPath: path) }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/SkillManager")
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.applicationIconImage = NSImage(contentsOf: resources.appendingPathComponent("SkillManager.icns"))
        setupMenu()
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            if let info = readService(), kill(info.pid, 0) == 0 {
                probe(info)
            } else {
                startService()
            }
        } catch { showError(error.localizedDescription) }
    }
    private func probe(_ info: Service) {
        var request = URLRequest(url: info.url.appendingPathComponent("api/health"), timeoutInterval: 3)
        request.setValue(info.token, forHTTPHeaderField: "x-skillmanager-token")
        let session = URLSession(configuration: .ephemeral, delegate: ProbeDelegate(), delegateQueue: .main)
        session.dataTask(with: request) { [weak self] data, response, error in
            defer { session.finishTasksAndInvalidate() }
            guard let self else { return }
            let health = data.flatMap { try? JSONDecoder().decode([String:Bool].self, from: $0) }
            if (response as? HTTPURLResponse)?.statusCode == 200, health?["ready"] == true {
                let expected = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                guard let expected, (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "X-SkillManager-Version") == expected else {
                    self.showError("本地服务与应用版本不同。请先退出旧版 Skill Manager，再重新打开。如果旧服务由命令行启动，请先在活动监视器中结束该服务（进程号 \(info.pid)）。")
                    return
                }
                self.connect(to: info)
            } else if self.process == nil && ((error as? URLError)?.code == .cannotConnectToHost || kill(info.pid, 0) != 0) {
                self.startService()
            } else {
                self.showError("本地服务未通过连接检查。请确认后台扫描结束，退出旧版服务后重新打开。")
            }
        }.resume()
    }
    private func startService() {
        do {
            let log = root.appendingPathComponent("desktop.log")
            if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
            let handle = try FileHandle(forWritingTo: log); handle.seekToEndOfFile()
            let p = Process(); p.executableURL = resources.appendingPathComponent("node"); p.arguments = [resources.appendingPathComponent("app/src/server.mjs").path]
            p.environment = ProcessInfo.processInfo.environment.merging(["SKILLMANAGER_ROOT": root.path]) { _, value in value }
            defer { try? handle.close() }
            p.standardOutput = handle
            p.standardError = handle
            p.terminationHandler = { [weak self] child in
                DispatchQueue.main.async {
                    guard let self, self.process === child, self.serviceURL != nil else { return }
                    self.process = nil
                    let alert = NSAlert()
                    alert.messageText = "本地服务已停止"
                    alert.informativeText = "如有尚未保存的内容，请先复制草稿。重新连接会刷新技能库窗口。"
                    alert.addButton(withTitle: "保留当前窗口")
                    alert.addButton(withTitle: "重新连接")
                    if alert.runModal() == .alertSecondButtonReturn {
                        self.serviceURL = nil
                        self.startService()
                    }
                }
            }
            try p.run()
            process = p
            waitForServer(60)
        } catch { showError(error.localizedDescription) }
    }
    typealias Service = (url: URL, pid: Int32, token: String)
    func readService() -> Service? {
        let file = root.appendingPathComponent("service.json")
        let prefix = "http://127.0.0.1:"
        guard let data = try? Data(contentsOf: file),
              let info = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let rawURL = info["url"] as? String,
              rawURL.hasPrefix(prefix), let port = UInt16(rawURL.dropFirst(prefix.count)),
              port > 0, rawURL == prefix + String(port), let url = URL(string: rawURL),
              let pid = info["pid"] as? Int, let safePID = Int32(exactly: pid), safePID > 0,
              let token = info["token"] as? String, token.utf8.count == 64,
              token.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
        else { return nil }
        return (url, safePID, token)
    }
    func connect(to service: Service) {
        serviceURL = service.url
        accessToken = service.token
        if window == nil {
            setupWindows()
        } else {
            panel?.close()
            panelRelease?.invalidate()
            releaseQuickPanel()
            replaceWebView(in: window)
            showManager()
        }
    }
    func waitForServer(_ remaining: Int) {
        if let info = readService(), info.pid == process?.processIdentifier, process?.isRunning == true {
            connect(to: info)
            return
        }
        if remaining == 0 || process?.isRunning == false {
            if let info = readService(), info.pid != process?.processIdentifier, kill(info.pid, 0) == 0 {
                probe(info)
            } else {
                showError("本地服务未能启动。请查看 \(root.path)/desktop.log")
            }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.waitForServer(remaining - 1) }
    }
    func showError(_ message: String) { let alert = NSAlert(); alert.messageText = "Skill Manager 启动失败"; alert.informativeText = message; alert.runModal(); NSApp.terminate(nil) }
    func makeWebView(quick: Bool = false) -> WKWebView {
        let config = WKWebViewConfiguration(); config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        let web = WKWebView(frame: .zero, configuration: config); web.navigationDelegate = self; web.setValue(false, forKey: "drawsBackground")
        var components = URLComponents(url: serviceURL, resolvingAgainstBaseURL: false)!
        components.path = "/"
        if quick {
            components.queryItems = [URLQueryItem(name: "mode", value: "quick"),
                                     URLQueryItem(name: "activeBundle", value: activeBundle)]
        }
        components.fragment = "token=" + accessToken
        web.load(URLRequest(url: components.url!))
        return web
    }
    private func replaceWebView(in owner: NSWindow) {
        let quick = owner === panel
        let old = quick ? quickWeb : mainWeb
        old?.navigationDelegate = nil
        old?.configuration.userContentController.removeScriptMessageHandler(forName: "native", contentWorld: .page)
        let replacement = makeWebView(quick: quick)
        if quick { quickWeb = replacement } else { mainWeb = replacement }
        owner.contentView = replacement
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        showRecovery(for: webView, title: "页面已意外关闭")
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard webView.url == nil, (error as? URLError)?.code != .cancelled else { return }
        showRecovery(for: webView, title: "未能载入本地页面")
    }
    private func showRecovery(for webView: WKWebView, title: String) {
        guard let owner = webView.window, owner.contentView === webView,
              webView === mainWeb || webView === quickWeb else { return }
        let heading = NSTextField(labelWithString: title)
        heading.font = .systemFont(ofSize: 18, weight: .semibold)
        let quick = webView === quickWeb
        let message = NSTextField(wrappingLabelWithString: quick ? "请重新打开技能面板。" :
            "重新打开技能库后，可在对应技能中找回已保存的正文草稿。未保存的修改可能已经丢失。")
        message.textColor = .secondaryLabelColor
        message.alignment = .center
        let button = NSButton(title: quick ? "重新打开面板" : "重新打开技能库", target: self, action: #selector(retryPage(_:)))
        button.keyEquivalent = "\r"
        let stack = NSStackView(views: [heading, message, button])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        let container = NSView()
        container.addSubview(stack)
        stack.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([stack.centerXAnchor.constraint(equalTo: container.centerXAnchor),
                                     stack.centerYAnchor.constraint(equalTo: container.centerYAnchor),
                                     message.widthAnchor.constraint(equalToConstant: 380)])
        owner.contentView = container
    }
    @objc private func retryPage(_ sender: NSButton) {
        guard let owner = sender.window, owner === window || owner === panel, serviceURL != nil else { return }
        replaceWebView(in: owner)
    }
    func setupWindows() {
        mainWeb = makeWebView(); window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 790), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.delegate = self
        window.title = "Skill Manager"
        window.minSize = NSSize(width: 850, height: 600)
        window.contentView = mainWeb
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("SkillManagerLibrary")
        showManager()
        registerShortcut()
    }
    func setupQuickPanel() {
        quickWeb = makeWebView(quick: true)
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 760, height: 590), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        panel.title = "技能面板"; panel.level = .floating; panel.isReleasedWhenClosed = false; panel.contentView = quickWeb; panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]; panel.center()
        panel.delegate = self
    }
    private var checkingEditor = false
    private var allowQuit = false
    private func protectEditor(quitting: Bool) {
        guard !checkingEditor, let mainWeb else { return }
        checkingEditor = true
        mainWeb.callAsyncJavaScript("return await (window.requestEditorClose?.() ?? true)", arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            self.checkingEditor = false
            switch result {
            case .success(let accepted):
                guard accepted as? Bool == true else { return }
                if quitting {
                    self.allowQuit = true
                    NSApp.terminate(nil)
                } else {
                    self.window.close()
                }
            case .failure(let error):
                self.showManager()
                let alert = NSAlert()
                alert.messageText = "无法确认当前修改是否已保存"
                alert.informativeText = "请先保留尚未保存的文字。" + error.localizedDescription
                alert.addButton(withTitle: "返回窗口")
                alert.addButton(withTitle: quitting ? "仍要退出" : "仍要关闭")
                if alert.runModal() == .alertSecondButtonReturn {
                    if quitting { self.allowQuit = true; NSApp.terminate(nil) }
                    else { self.window.close() }
                }
            }
        }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        guard sender === window, sender.contentView === mainWeb else { return true }
        protectEditor(quitting: false)
        return false
    }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !allowQuit, mainWeb != nil, window.contentView === mainWeb else { return .terminateNow }
        protectEditor(quitting: true)
        return .terminateCancel
    }
    func windowWillClose(_ notification: Notification) {
        guard let closing = notification.object as? NSWindow, closing === panel else { return }
        panelRelease?.invalidate()
        panelRelease = Timer.scheduledTimer(withTimeInterval: 5, repeats: false) { [weak self] _ in
            self?.releaseQuickPanel()
        }
    }
    private func releaseQuickPanel() {
        panelRelease = nil
        guard let panel, !panel.isVisible else { return }
        quickWeb.stopLoading()
        quickWeb.configuration.userContentController.removeScriptMessageHandler(forName: "native", contentWorld: .page)
        panel.contentView = nil
        quickWeb = nil
        self.panel = nil
    }
    func setupMenu() {
        let main = NSMenu(), item = NSMenuItem(), app = NSMenu(); item.submenu = app; main.addItem(item)
        app.addItem(withTitle: "关于 Skill Manager", action: #selector(about), keyEquivalent: ""); app.addItem(.separator())
        app.addItem(withTitle: "管理仓库", action: #selector(showManager), keyEquivalent: "1"); app.addItem(withTitle: "技能面板", action: #selector(showQuick), keyEquivalent: "2")
        app.addItem(withTitle: "设置…", action: #selector(showSettings), keyEquivalent: ",")
        app.addItem(.separator()); app.addItem(withTitle: "退出 Skill Manager", action: #selector(quit), keyEquivalent: "q")
        let editItem = NSMenuItem(), edit = NSMenu(title: "编辑"); editItem.submenu = edit; main.addItem(editItem)
        for (title, selector, key) in [("撤销", "undo:", "z"), ("剪切", "cut:", "x"), ("复制", "copy:", "c"), ("粘贴", "paste:", "v"), ("全选", "selectAll:", "a")] { edit.addItem(withTitle: title, action: Selector(selector), keyEquivalent: key) }
        let windows = NSMenu(title: "窗口")
        windows.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        windows.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        let windowItem = NSMenuItem()
        windowItem.submenu = windows
        main.addItem(windowItem)
        NSApp.mainMenu = main
        NSApp.windowsMenu = windows
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let icon = NSImage(contentsOf: resources.appendingPathComponent("SkillManager.icns")) {
            icon.size = NSSize(width: 20, height: 20)
            status.button?.image = icon
            status.button?.imagePosition = .imageOnly
        }
        status.button?.toolTip = "Skill Manager · 技能面板"
        status.button?.setAccessibilityLabel("Skill Manager 技能面板")
        let menu = NSMenu(); menu.addItem(withTitle: "技能面板", action: #selector(showQuick), keyEquivalent: ""); menu.addItem(withTitle: "管理仓库", action: #selector(showManager), keyEquivalent: ""); menu.addItem(.separator()); menu.addItem(withTitle: "退出", action: #selector(quit), keyEquivalent: ""); status.menu = menu
    }
    @discardableResult func registerShortcut() -> Bool {
        if let current = hotKey { UnregisterEventHotKey(current); hotKey = nil }
        if handler == nil {
            var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            InstallEventHandler(GetApplicationEventTarget(), { _, _, context in
                if let context = context { let app = Unmanaged<AppDelegate>.fromOpaque(context).takeUnretainedValue(); DispatchQueue.main.async { app.showQuick() } }; return noErr
            }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
        }
        let alternate = UserDefaults.standard.bool(forKey: "alternateShortcut"), modifiers = alternate ? UInt32(cmdKey | shiftKey) : UInt32(controlKey | optionKey)
        let result = RegisterEventHotKey(UInt32(kVK_Space), modifiers, EventHotKeyID(signature: 0x534B4D47, id: 1), GetApplicationEventTarget(), 0, &hotKey)
        return result == noErr
    }
    @objc func showSettings() { showManager(); mainWeb?.evaluateJavaScript("window.showSettings()", completionHandler: nil) }
    @objc func about() { NSApp.orderFrontStandardAboutPanel(options: [.applicationName: "Skill Manager", .applicationVersion: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""]) }
    @objc func showManager() {
        guard let window else { return }
        panel?.close()
        if window.isMiniaturized { window.deminiaturize(nil) }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    @objc func showQuick() {
        guard serviceURL != nil else { return }
        if let panel, panel.isVisible && panel.isKeyWindow { panel.close(); return }
        activeBundle = NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? ""
        panelRelease?.invalidate()
        panelRelease = nil
        if let panel, !panel.isVisible && (quickWeb.isLoading || panel.contentView !== quickWeb) { releaseQuickPanel() }
        let existing = panel != nil
        if !existing { setupQuickPanel() }
        panel.center(); panel.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true)
        if existing, let encoded = try? JSONSerialization.data(withJSONObject: [activeBundle]), let text = String(data: encoded, encoding: .utf8) { quickWeb.evaluateJavaScript("window.setActiveBundle(\(text)[0])", completionHandler: nil) }
    }
    @objc func quit() { NSApp.terminate(nil) }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { showManager(); return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
    func applicationWillTerminate(_ notification: Notification) {
        if let hotKey { UnregisterEventHotKey(hotKey) }
        if let handler { RemoveEventHandler(handler) }
        process?.terminationHandler = nil
        if let process, process.isRunning { process.terminate() }
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, serviceURL != nil, origin.protocol == "http",
              origin.host == serviceURL.host, origin.port == serviceURL.port, let data = message.body as? [String: Any], let action = data["action"] as? String else { replyHandler(nil, "不允许的原生请求"); return }
        let value = data["value"] as? String ?? ""
        switch action {
        case "copy":
            NSPasteboard.general.clearContents(); guard NSPasteboard.general.setString(value, forType: .string) else { replyHandler(nil, "无法写入剪贴板"); return }
        case "reveal":
            let requested = URL(fileURLWithPath: value)
            let folder = requested.standardizedFileURL.resolvingSymlinksInPath()
            let managedRoot = root.standardizedFileURL.resolvingSymlinksInPath()
            var isDirectory: ObjCBool = false
            guard value.hasPrefix("/"),
                  FileManager.default.fileExists(atPath: folder.path, isDirectory: &isDirectory),
                  isDirectory.boolValue else { replyHandler(nil, "未找到受管理的文件夹"); return }
            if !folder.pathComponents.starts(with: managedRoot.pathComponents) {
                // Only the service knows which external loading directories were actually detached.
                var request = URLRequest(url: serviceURL.appendingPathComponent("api/action"), timeoutInterval: 5)
                request.httpMethod = "POST"
                request.setValue(accessToken, forHTTPHeaderField: "x-skillmanager-token")
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                request.httpBody = try? JSONSerialization.data(withJSONObject: ["method":"revealFolder", "args":[value]])
                let session = URLSession(configuration: .ephemeral, delegate: ProbeDelegate(), delegateQueue: .main)
                session.dataTask(with: request) { data, response, _ in
                    defer { session.finishTasksAndInvalidate() }
                    guard (response as? HTTPURLResponse)?.statusCode == 200, let data,
                          let result = try? JSONDecoder().decode([String:Bool].self, from: data),
                          result["result"] == true,
                          requested.standardizedFileURL.resolvingSymlinksInPath().path == folder.path else {
                        replyHandler(nil, "无法核实文件夹位置，请重新检查目录")
                        return
                    }
                    NSWorkspace.shared.activateFileViewerSelecting([folder])
                    replyHandler(true, nil)
                }.resume()
                return
            }
            NSWorkspace.shared.activateFileViewerSelecting([folder])
        case "preferences":
            guard let bytes = value.data(using: .utf8), let prefs = (try? JSONSerialization.jsonObject(with: bytes)) as? [String: Any], let shortcut = prefs["shortcut"] as? String, let menuBar = prefs["menuBar"] as? Bool else { replyHandler(nil, "设置格式无效"); return }
            let previous = UserDefaults.standard.bool(forKey: "alternateShortcut")
            let alternate = shortcut == "alternate"
            if previous != alternate || hotKey == nil {
                UserDefaults.standard.set(alternate, forKey: "alternateShortcut")
                if !registerShortcut() {
                    UserDefaults.standard.set(previous, forKey: "alternateShortcut"); registerShortcut()
                    replyHandler(nil, "快捷键已被占用，请选择另一组快捷键"); return
                }
            }
            status.isVisible = menuBar
        case "integrations": NSWorkspace.shared.open(resources.appendingPathComponent("integrations"))
        case "manage": showManager()
        case "hide":
            panel?.close()
            if !activeBundle.isEmpty && activeBundle != Bundle.main.bundleIdentifier { NSRunningApplication.runningApplications(withBundleIdentifier: activeBundle).first?.activate(options: []) }
        default: replyHandler(nil, "不支持的操作"); return
        }
        replyHandler(true, nil)
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard navigationAction.targetFrame?.isMainFrame == true, let url = navigationAction.request.url, let expected = serviceURL, url.scheme == expected.scheme, url.host == expected.host, url.port == expected.port else { decisionHandler(.cancel); return }; decisionHandler(.allow)
    }
}
let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.run()
