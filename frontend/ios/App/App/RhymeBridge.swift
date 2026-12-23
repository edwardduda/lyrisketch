import Capacitor
import Foundation

/// JavaScript bridge for on-device rhyme suggestions (see RhymeEngine.swift and frontend/src/lib/rhymes.ts).
@objc(RhymeBridge)
final class RhymeBridge: CAPPlugin, CAPBridgedPlugin {
    let identifier = "RhymeBridge"
    let jsName = "RhymeBridge"
    let pluginMethods: [CAPPluginMethod] = {
        var methods: [CAPPluginMethod] = [
            CAPPluginMethod(name: "find", returnType: CAPPluginReturnPromise),
            CAPPluginMethod(name: "warmUp", returnType: CAPPluginReturnPromise)
        ]
        #if DEBUG
        methods.append(CAPPluginMethod(name: "verifyGolden", returnType: CAPPluginReturnPromise))
        #endif
        return methods
    }()

    private let queue = DispatchQueue(label: "com.lyrisketch.rhymes", qos: .userInitiated)
    private var engine: RhymeEngine?

    /// Loads the model and index once (about 70 MB of mapped data); call only on `queue`.
    private func loadedEngine() throws -> RhymeEngine {
        if let engine { return engine }
        let loaded = try RhymeEngine()
        engine = loaded
        return loaded
    }

    @objc func warmUp(_ call: CAPPluginCall) {
        queue.async {
            do {
                _ = try self.loadedEngine()
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func find(_ call: CAPPluginCall) {
        guard let word = call.getString("word")?.trimmingCharacters(in: .whitespacesAndNewlines), !word.isEmpty else {
            call.reject("Missing word.")
            return
        }
        let mode = RhymeMode(rawValue: call.getString("mode") ?? "all") ?? .all
        let k = max(1, min(call.getInt("k") ?? 20, 100))
        queue.async {
            do {
                let results = try self.loadedEngine().find(word, mode: mode, k: k)
                call.resolve(["results": results.map { ["word": $0.word, "phon": $0.phon, "kind": $0.kind, "score": $0.score] }])
            } catch RhymeError.notInDictionary {
                call.reject(RhymeError.notInDictionary(word).localizedDescription, "NOT_FOUND")
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    #if DEBUG
    /// Compares the engine with rhymes.py results bundled in rhyme-golden.json.
    /// Run from Safari's Web Inspector: `Capacitor.Plugins.RhymeBridge.verifyGolden()`.
    @objc func verifyGolden(_ call: CAPPluginCall) {
        queue.async {
            do {
                let started = Date()
                let engine = try self.loadedEngine()
                let loadSeconds = Date().timeIntervalSince(started)
                guard let url = Bundle.main.url(forResource: "rhyme-golden", withExtension: "json"),
                      let golden = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]] else {
                    throw RhymeError.missingResource("rhyme-golden.json")
                }
                var overlap: [String: [Double]] = [:]
                let lookups = Date()
                for case let (word?, mode?, want?) in golden.map({ ($0["word"] as? String, $0["mode"] as? String, $0["results"] as? [String]) }) {
                    let got = try engine.find(word, mode: RhymeMode(rawValue: mode) ?? .all, k: 10).map(\.word)
                    let value = want.isEmpty && got.isEmpty ? 1 : Double(Set(got).intersection(want).count) / Double(max(want.count, got.count))
                    overlap[mode, default: []].append(value)
                }
                let perLookup = Date().timeIntervalSince(lookups) / Double(max(golden.count, 1))
                var summary: [String: Any] = ["loadMs": Int(loadSeconds * 1000), "lookupMs": Int(perLookup * 1000)]
                for (mode, values) in overlap {
                    summary[mode] = (values.reduce(0, +) / Double(values.count) * 100).rounded() / 10
                }
                print("RhymeBridge golden check:", summary)
                call.resolve(summary)
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }
    #endif
}
