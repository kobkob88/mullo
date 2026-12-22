import SwiftUI
import UIKit
import WebKit

let mulloAppURL = URL(string: "https://mullo.lizai.io/app/")!
let mulloHost = "mullo.lizai.io"

struct MulloWebView: UIViewRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.limitsNavigationsToAppBoundDomains = true
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        let content = config.userContentController
        Self.addScripts(content)
        content.add(context.coordinator, name: "mulloNative")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloWatch")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloRecorder")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloSignIn")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloStore")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloOnPhone")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloUpload")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloPush")
        content.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "mulloSession")

        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.allowsBackForwardNavigationGestures = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.showsVerticalScrollIndicator = false
        web.scrollView.showsHorizontalScrollIndicator = false
        web.isOpaque = false
        web.backgroundColor = .black
        if #available(iOS 16.4, *) { web.isInspectable = true }
        context.coordinator.web = web
        WatchInbox.shared.onNewNote = { [weak web] in
            web?.evaluateJavaScript("window.dispatchEvent(new Event('mullo-watch'))", completionHandler: nil)
        }
        let coordinator = context.coordinator
        Reminders.shared.onTap = { [weak coordinator] in coordinator?.handTaps() }
        Reminders.shared.onOpen = { [weak coordinator] in coordinator?.openWaitingTask() }
        Push.shared.onToken = { [weak web] in
            web?.evaluateJavaScript("window.dispatchEvent(new Event('mullo-push'))", completionHandler: nil)
        }
        Push.shared.onOpen = { [weak coordinator] in coordinator?.openWaitingTask() }
        SessionKeychain.shared.onChange = { [weak web] json in
            guard let web else { return }
            Self.addScripts(web.configuration.userContentController)
            web.evaluateJavaScript("window.__mulloSessionFromNative && window.__mulloSessionFromNative(\(Self.jsString(json)))", completionHandler: nil)
        }
        web.load(URLRequest(url: mulloAppURL))
        coordinator.watchLoad()
        return web
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    @MainActor
    static func addScripts(_ content: WKUserContentController) {
        content.removeAllUserScripts()
        let session = "window.__mulloSession = \(jsString(SessionKeychain.shared.load()));"
        content.addUserScript(WKUserScript(source: session, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addUserScript(WKUserScript(source: Bridge.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    static func jsString(_ text: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [text])) ?? Data("[\"\"]".utf8)
        let array = String(data: data, encoding: .utf8) ?? "[\"\"]"
        return String(array.dropFirst().dropLast())
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate,
                             WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
        weak var web: WKWebView?
        private var downloads: [ObjectIdentifier: URL] = [:]
        private var lastOutside: (url: URL, at: Date)?

        private func isMullo(_ url: URL) -> Bool {
            url.scheme == "https" && url.host == mulloHost && url.path.hasPrefix("/app")
        }

        private func fromMullo(_ message: WKScriptMessage) -> Bool {
            let origin = message.frameInfo.securityOrigin
            return message.frameInfo.isMainFrame && origin.protocol == "https" && origin.host == mulloHost
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard fromMullo(message), let body = message.body as? [String: Any] else { return }
            switch body["op"] as? String {
            case "recording":
                UIApplication.shared.isIdleTimerDisabled = (body["on"] as? Bool) == true && !NativeRecorder.shared.isRecording
            case "reminders":
                if let json = body["json"] as? String { Reminders.shared.save(json) }
            case "tapsDone":
                if let json = body["json"] as? String { Reminders.shared.tapsDone(json) }
            case "nudgeDone":
                if let json = body["json"] as? String { Afternoon.answersDone(json) }
            case "shareFile":
                shareFile(body)
            default:
                break
            }
        }

        func handTaps() {
            let taps = Reminders.shared.tapsJSON()
            let answers = Afternoon.answersJSON()
            web?.evaluateJavaScript("window.__mulloReminderTaps = \(taps); window.__mulloNudgeAnswers = \(answers); window.dispatchEvent(new Event('mullo-reminder'))",
                                    completionHandler: nil)
        }

        private func openAgain(_ hash: String, in web: WKWebView) {
            web.evaluateJavaScript("if (location.hash === '\(hash)') { scrollTo(0, 0); dispatchEvent(new HashChangeEvent('hashchange')) } else location.hash = '\(hash)'",
                                   completionHandler: nil)
        }

        func openWaitingTask() {
            guard let web, !web.isLoading, web.url.map(isMullo) == true else { return }
            if let note = Push.shared.noteWaiting {
                Push.shared.noteWaiting = nil
                web.evaluateJavaScript("location.hash = '#/rec/\(note)'", completionHandler: nil)
                return
            }
            if Reminders.shared.morningWaiting {
                Reminders.shared.morningWaiting = false
                openAgain("#/ai/morning", in: web)
                return
            }
            if let hash = Reminders.shared.hashWaiting, ["#/ai/wrapup", "#/ai/waiting"].contains(hash) {
                Reminders.shared.hashWaiting = nil
                openAgain(hash, in: web)
                return
            }
            guard let id = Reminders.shared.openWaiting else { return }
            Reminders.shared.openWaiting = nil
            web.evaluateJavaScript("location.hash = '#/actions/\(id)'", completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            if webView.url.map(isMullo) == true { watchLoad() }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            guard webView.url.map(isMullo) == true else { return }
            handTaps()
            openWaitingTask()
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            guard fromMullo(message), let body = message.body as? [String: Any], let op = body["op"] as? String else {
                replyHandler(nil, "refused")
                return
            }
            if message.name == "mulloStore" {
                let store = Store.shared
                switch op {
                case "product": Task { replyHandler(await store.productInfo(), nil) }
                case "products": Task { replyHandler(await store.productsInfo(), nil) }
                case "buy": Task { replyHandler(await store.buy(userId: body["userId"] as? String ?? "", plan: body["plan"] as? String ?? "pro"), nil) }
                case "current": Task { replyHandler(await store.current(), nil) }
                case "restore": Task { replyHandler(await store.restore(), nil) }
                case "manage": store.manage(); replyHandler(true, nil)
                default: replyHandler(nil, "unknown")
                }
                return
            }
            if message.name == "mulloOnPhone" {
                let phone = OnPhone.shared
                let language = body["language"] as? String
                switch op {
                case "status": Task { replyHandler(await phone.status(language: language), nil) }
                case "set": Task { replyHandler(await phone.set(on: body["on"] as? Bool ?? false, language: language), nil) }
                case "can": Task { replyHandler(await phone.can(language: language, target: body["target"] as? String), nil) }
                case "put": replyHandler(phone.put(id: body["id"] as? String ?? "", base64: body["b64"] as? String ?? "", first: body["first"] as? Bool ?? false), nil)
                case "start": Task { replyHandler(await phone.start(id: body["id"] as? String ?? "", language: language), nil) }
                case "result": replyHandler(phone.result(id: body["id"] as? String ?? ""), nil)
                default: replyHandler(nil, "unknown")
                }
                return
            }
            if message.name == "mulloPush" {
                switch op {
                case "info": Task { replyHandler(await Push.shared.info(), nil) }
                default: replyHandler(nil, "unknown")
                }
                return
            }
            if message.name == "mulloUpload" {
                let uploads = Uploads.shared
                let id = body["id"] as? String ?? ""
                switch op {
                case "put": replyHandler(uploads.put(id: id, base64: body["b64"] as? String ?? "", first: body["first"] as? Bool ?? false), nil)
                case "start":
                    let json = body["json"] as? String ?? ""
                    DispatchQueue.global(qos: .userInitiated).async {
                        let answer = uploads.startUpload(id: id, json: json)
                        DispatchQueue.main.async { replyHandler(answer, nil) }
                    }
                case "result": replyHandler(uploads.result(id: id), nil)
                case "list": replyHandler(uploads.list(), nil)
                case "forget": uploads.forget(id: id); replyHandler(true, nil)
                case "cancel": uploads.cancel(id: id); replyHandler(true, nil)
                case "prefs": uploads.setPrefs(body["json"] as? String ?? ""); replyHandler(true, nil)
                default: replyHandler(nil, "unknown")
                }
                return
            }
            if message.name == "mulloSession" {
                switch op {
                case "save":
                    let json = body["json"] as? String ?? ""
                    SessionKeychain.shared.save(json)
                    replyHandler(SessionKeychain.shared.load() == json, nil)
                case "clear":
                    SessionKeychain.shared.clear()
                    WatchBackground.shared.signedOut()
                    replyHandler(true, nil)
                default: replyHandler(nil, "unknown")
                }
                if let content = web?.configuration.userContentController { MulloWebView.addScripts(content) }
                return
            }
            if message.name == "mulloSignIn" {
                let nonce = body["nonce"] as? String ?? ""
                let reply = { (json: String) in replyHandler(json, nil) }
                switch op {
                case "google": SignIn.shared.google(nonceHash: nonce, done: reply)
                case "apple": SignIn.shared.apple(nonceHash: nonce, done: reply)
                case "apple-code": SignIn.shared.appleCode(done: reply)
                default: replyHandler(nil, "unknown")
                }
                return
            }
            if message.name == "mulloRecorder" {
                let rec = NativeRecorder.shared
                switch op {
                case "start": rec.start(id: body["id"] as? String) { error in replyHandler(error == nil ? true : nil, error) }
                case "poll": replyHandler(rec.poll(), nil)
                case "pause": rec.pause(); replyHandler(true, nil)
                case "resume": rec.resume(); replyHandler(true, nil)
                case "stop": Task { @MainActor in replyHandler(await rec.stop(upload: body["upload"] as? Bool ?? false, keep: body["keep"] as? Bool ?? false), nil) }
                case "saved": rec.saved(body["id"] as? String ?? ""); replyHandler(true, nil)
                default: replyHandler(nil, "unknown")
                }
                return
            }
            let inbox = WatchInbox.shared
            let id = body["id"] as? String ?? ""
            switch op {
            case "list":
                replyHandler(inbox.listJSON(), nil)
            case "done":
                inbox.done(id)
                replyHandler(true, nil)
            case "log":
                replyHandler(inbox.logJSON(), nil)
            case "reply":
                replyHandler(inbox.sendReply(body["json"] as? String ?? ""), nil)
            case "prefs":
                WatchBackground.shared.setPrefs(body["json"] as? String ?? "")
                replyHandler(true, nil)
            case "audio":
                DispatchQueue.global(qos: .userInitiated).async {
                    let b64 = inbox.audioBase64(id)
                    DispatchQueue.main.async { replyHandler(b64, nil) }
                }
            default:
                replyHandler(nil, "unknown")
            }
        }

        func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                     initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                     decisionHandler: @escaping (WKPermissionDecision) -> Void) {
            decisionHandler(origin.host == mulloHost && type == .microphone ? .grant : .deny)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if navigationAction.shouldPerformDownload { decisionHandler(.download); return }
            guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
            if isMullo(url) || ["about", "blob", "data"].contains(url.scheme ?? "") {
                decisionHandler(.allow)
                return
            }
            if navigationAction.targetFrame.map({ !$0.isMainFrame }) == true && url.scheme == "https" {
                decisionHandler(.allow)
                return
            }
            openOutside(url)
            decisionHandler(.cancel)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
            decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
        }

        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if let url = navigationAction.request.url { openOutside(url) }
            return nil
        }

        private func openOutside(_ url: URL) {
            guard ["https", "http", "mailto", "tel", "sms", "claude"].contains(url.scheme?.lowercased() ?? "") else { return }
            if let last = lastOutside, last.url == url, Date().timeIntervalSince(last.at) < 2 { return }
            lastOutside = (url, Date())
            UIApplication.shared.open(url)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            let e = error as NSError
            guard e.domain == NSURLErrorDomain, e.code != NSURLErrorCancelled else { return }
            showProblem(webView, "Mullo can't reach its server right now.")
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            let e = error as NSError
            guard e.domain == NSURLErrorDomain, e.code != NSURLErrorCancelled else { return }
            showProblem(webView, "Mullo can't reach its server right now.")
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            webView.load(URLRequest(url: mulloAppURL))
            watchLoad()
        }

        private func showProblem(_ webView: WKWebView, _ message: String) {
            watchdog?.cancel()
            let html = """
            <!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
            <body style="background:#101418;color:#eef2f6;font:17px -apple-system,system-ui;padding:80px 24px;text-align:center">
            <p>\(message)</p>
            <p><a style="color:#ff4d5e" href="\(mulloAppURL.absoluteString)">Try again</a></p></body>
            """
            webView.loadHTMLString(html, baseURL: nil)
        }

        private var watchdog: DispatchWorkItem?

        func watchLoad() {
            watchdog?.cancel()
            let check = DispatchWorkItem { [weak self] in
                guard let self, let web = self.web else { return }
                guard web.url.map(self.isMullo) != false else { return }
                web.evaluateJavaScript("document.body ? document.body.innerText.trim().length : 0") { result, _ in
                    if ((result as? Int) ?? 0) == 0 { self.showProblem(web, "Mullo is taking too long to open.") }
                }
            }
            watchdog = check
            DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: check)
        }

        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            download.delegate = self
        }

        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            download.delegate = self
        }

        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                      completionHandler: @escaping (URL?) -> Void) {
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent(suggestedFilename.isEmpty ? "mullo-file" : suggestedFilename)
            downloads[ObjectIdentifier(download)] = url
            completionHandler(url)
        }

        func downloadDidFinish(_ download: WKDownload) {
            guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)), let web else { return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = web
            web.window?.rootViewController?.present(sheet, animated: true)
        }

        func shareFile(_ body: [String: Any]) {
            guard let web, let mime = body["mime"] as? String,
                  let ext = ["image/png": "png", "application/pdf": "pdf"][mime],
                  let b64 = body["b64"] as? String, let data = Data(base64Encoded: b64),
                  !data.isEmpty, data.count <= 15_000_000 else { return }
            let name = (body["name"] as? String ?? "")
                .replacingOccurrences(of: "[^\\p{L}\\p{N} _-]+", with: " ", options: .regularExpression)
                .trimmingCharacters(in: .whitespaces).prefix(60)
            let dir = FileManager.default.temporaryDirectory.appendingPathComponent("share", isDirectory: true)
            try? FileManager.default.removeItem(at: dir)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let url = dir.appendingPathComponent("\(name.isEmpty ? "Mullo note" : String(name)).\(ext)")
            guard (try? data.write(to: url)) != nil else { return }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = web
            web.window?.rootViewController?.present(sheet, animated: true)
        }

        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            downloads.removeValue(forKey: ObjectIdentifier(download))
        }
    }
}
