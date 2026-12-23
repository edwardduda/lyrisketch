import Accelerate
import CoreML
import Foundation

/// Rhyme lookup on the device. A port of `RhymeIndex.find` in ml/phonetic-embeddings/rhymes.py
/// (step by step it mirrors ml/phonetic-embeddings/check_mobile_export.py, which reads the same files).
/// The query word is encoded by the Core ML model (Neural Engine where available); candidates are
/// scored against the bundled fp16 vectors with Accelerate.
struct RhymeSuggestion {
    let word: String
    let phon: String
    let kind: String
    let score: Float
}

enum RhymeError: LocalizedError {
    case notInDictionary(String)
    case missingResource(String)
    case badModelOutput

    var errorDescription: String? {
        switch self {
        case .notInDictionary(let word): return "“\(word)” isn’t in the rhyme dictionary."
        case .missingResource(let name): return "Rhyme data is missing (\(name))."
        case .badModelOutput: return "The rhyme model returned an unexpected result."
        }
    }
}

enum RhymeMode: String {
    case perfect, near, all
}

enum Phonetics {
    static let vowels = Set("aeiouɑæəɛɪɔʊɝ".unicodeScalars)
    static let stress = Set("ˈˌ".unicodeScalars)
    static let diphthongs: Set<String> = ["aɪ", "aʊ", "eɪ", "oʊ", "ɔɪ"]
    static let consonantClass: [String: String] = {
        var map: [String: String] = [:]
        for (chars, cls) in [("mnŋ", "N"), ("ptkc", "T"), ("bdɡg", "D"), ("fθsʃh", "S"), ("vðzʒ", "Z"), ("ɫl", "L"), ("ɹr", "R"), ("wjy", "W")] {
            for scalar in chars.unicodeScalars { map[String(scalar)] = cls }
        }
        return map
    }()

    /// Python iterates code points, so this works on unicode scalars rather than grapheme clusters.
    static func tokenize(_ phon: String, mode: String = "phoneme") -> [String] {
        let scalars = Array(phon.unicodeScalars)
        if mode == "char" { return scalars.map { String($0) } }
        var tokens: [String] = []
        var i = 0
        while i < scalars.count {
            if i + 1 < scalars.count {
                var pair = String.UnicodeScalarView()
                pair.append(scalars[i])
                pair.append(scalars[i + 1])
                if diphthongs.contains(String(pair)) {
                    tokens.append(String(pair))
                    i += 2
                    continue
                }
            }
            tokens.append(String(scalars[i]))
            i += 1
        }
        return tokens
    }

    static func isVowel(_ token: String) -> Bool {
        token.unicodeScalars.first.map { vowels.contains($0) } ?? false
    }

    static func rhymeStart(_ tokens: [String]) -> Int {
        for mark in ["ˈ", "ˌ"] {
            if let idx = tokens.lastIndex(of: mark) {
                if let j = tokens[(idx + 1)...].firstIndex(where: isVowel) { return j }
            }
        }
        return tokens.lastIndex(where: isVowel) ?? 0
    }

    static func rhymeTail(_ phon: String) -> [String] {
        let tokens = tokenize(phon)
        return tokens[rhymeStart(tokens)...].filter { !($0.unicodeScalars.first.map(stress.contains) ?? false) }
    }

    static func rhymeKey(_ phon: String) -> String { rhymeTail(phon).joined() }

    static func stressedVowel(_ phon: String) -> String { rhymeTail(phon).first ?? "" }

    static func nearKey(_ phon: String) -> String {
        let tail = rhymeTail(phon)
        guard let first = tail.first else { return "" }
        return first + tail.dropFirst().map { isVowel($0) ? "V" : (consonantClass[$0] ?? $0) }.joined()
    }

    static func syllables(_ phon: String) -> Int { rhymeTail(phon).filter(isVowel).count }

    static func bare(_ phon: String) -> String {
        var view = String.UnicodeScalarView()
        view.append(contentsOf: phon.unicodeScalars.filter { !stress.contains($0) })
        return String(view)
    }

    static func letters(_ word: String) -> String {
        String(word.lowercased().unicodeScalars.filter { ("a"..."z").contains($0) }.map(Character.init))
    }
}

final class RhymeEngine {
    private let model: MLModel
    private let vectors: Data
    private let dim: Int
    private let count: Int
    private let words: [String]
    private let phons: [String]
    private let common: [Float]
    private let rhyme: [Int]
    private let near: [Int]
    private let vowel: [Int]
    private let syllables: [Float]
    private let keyIDs: [String: [String: Int]]
    private let lookup: [String: Any]
    private let vocab: [String: Int]
    private let inflections: [String]
    private let tokenizeMode: String
    private let reverse: Bool
    private let maxLen: Int
    private let tailPool: Bool
    private let pool: Int
    private let mmrLambda: Float
    private let maxPerRhyme: Int
    private let commonBonus: Float
    private let syllablePenalty: Float

    init(bundle: Bundle = .main) throws {
        guard let modelURL = bundle.url(forResource: "RhymeEncoder", withExtension: "mlmodelc") else {
            throw RhymeError.missingResource("RhymeEncoder")
        }
        guard let indexURL = bundle.url(forResource: "rhyme-index", withExtension: "json") else {
            throw RhymeError.missingResource("rhyme-index.json")
        }
        guard let vectorsURL = bundle.url(forResource: "rhyme-vectors", withExtension: "bin") else {
            throw RhymeError.missingResource("rhyme-vectors.bin")
        }
        let config = MLModelConfiguration()
        config.computeUnits = .all
        model = try MLModel(contentsOf: modelURL, configuration: config)
        vectors = try Data(contentsOf: vectorsURL, options: .alwaysMapped)

        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: indexURL)) as? [String: Any] ?? [:]
        func field<T>(_ key: String) throws -> T {
            guard let value = json[key] as? T else { throw RhymeError.missingResource("rhyme-index.json: \(key)") }
            return value
        }
        dim = try field("dim")
        count = try field("count")
        words = try field("words")
        phons = try field("phons")
        common = (try field("common") as String).map { $0 == "1" ? 1 : 0 }
        rhyme = try field("rhyme")
        near = try field("near")
        vowel = try field("vowel")
        syllables = (try field("syllables") as [Int]).map(Float.init)
        vocab = try field("vocab")
        inflections = try field("inflections")
        lookup = try field("lookup")
        let keys: [String: [String]] = try field("keys")
        keyIDs = keys.mapValues { Dictionary(uniqueKeysWithValues: $0.enumerated().map { ($1, $0) }) }
        let settings: [String: Any] = try field("settings")
        tokenizeMode = settings["tokenize"] as? String ?? "phoneme"
        reverse = settings["reverse"] as? Bool ?? false
        maxLen = settings["max_len"] as? Int ?? 32
        tailPool = (settings["pool"] as? String) == "tail"
        let ranking: [String: Any] = try field("ranking")
        pool = ranking["pool"] as? Int ?? 400
        mmrLambda = (ranking["mmrLambda"] as? NSNumber)?.floatValue ?? 0.75
        maxPerRhyme = ranking["maxPerRhyme"] as? Int ?? 2
        commonBonus = (ranking["commonBonus"] as? NSNumber)?.floatValue ?? 0.1
        syllablePenalty = (ranking["syllablePenalty"] as? NSNumber)?.floatValue ?? 0.08
        guard vectors.count == count * dim * 2, words.count == count else {
            throw RhymeError.missingResource("rhyme-vectors.bin (size mismatch)")
        }
    }

    // MARK: encoding

    /// Mirrors train.encode_example: reverse so the rhyme sits at position 0, pool only the rhyme tail.
    func encode(_ phon: String) throws -> [Float] {
        let tokens = Phonetics.tokenize(phon, mode: tokenizeMode)
        let start = Phonetics.rhymeStart(tokens)
        let unk = vocab["<unk>"] ?? 1
        var ids = tokens.map { vocab[$0] ?? unk }
        var span: (Int, Int)
        if reverse {
            ids = Array(ids.reversed().prefix(maxLen))
            span = (0, min(tokens.count - start, maxLen))
        } else {
            ids = Array(ids.prefix(maxLen))
            span = start < ids.count ? (start, ids.count) : (0, ids.count)
        }
        if !tailPool { span = (0, ids.count) }

        let idArray = try MLMultiArray(shape: [1, NSNumber(value: maxLen)], dataType: .int32)
        let maskArray = try MLMultiArray(shape: [1, NSNumber(value: maxLen)], dataType: .float32)
        for i in 0..<maxLen {
            idArray[i] = NSNumber(value: i < ids.count ? ids[i] : 0)
            maskArray[i] = NSNumber(value: i >= span.0 && i < span.1 ? 1 : 0)
        }
        let input = try MLDictionaryFeatureProvider(dictionary: ["ids": idArray, "pool_mask": maskArray])
        guard let z = try model.prediction(from: input).featureValue(for: "z")?.multiArrayValue, z.count == dim else {
            throw RhymeError.badModelOutput
        }
        return (0..<dim).map { z[$0].floatValue }
    }

    // MARK: vectors

    private func convert(rows start: Int, count rows: Int, into out: UnsafeMutablePointer<Float>) {
        vectors.withUnsafeBytes { raw in
            let src = UnsafeMutableRawPointer(mutating: raw.baseAddress!.advanced(by: start * dim * 2))
            let width = vImagePixelCount(rows * dim)
            var srcBuffer = vImage_Buffer(data: src, height: 1, width: width, rowBytes: rows * dim * 2)
            var dstBuffer = vImage_Buffer(data: out, height: 1, width: width, rowBytes: rows * dim * 4)
            vImageConvert_Planar16FtoPlanarF(&srcBuffer, &dstBuffer, vImage_Flags(kvImageNoFlags))
        }
    }

    private func vector(_ i: Int) -> [Float] {
        var out = [Float](repeating: 0, count: dim)
        out.withUnsafeMutableBufferPointer { convert(rows: i, count: 1, into: $0.baseAddress!) }
        return out
    }

    /// Cosine similarity of every candidate with the query (vectors are unit length).
    private func similarities(_ q: [Float]) -> [Float] {
        var sim = [Float](repeating: 0, count: count)
        let chunk = 4096
        var buffer = [Float](repeating: 0, count: chunk * dim)
        buffer.withUnsafeMutableBufferPointer { buf in
            sim.withUnsafeMutableBufferPointer { out in
                for start in stride(from: 0, to: count, by: chunk) {
                    let rows = min(chunk, count - start)
                    convert(rows: start, count: rows, into: buf.baseAddress!)
                    // (rows x dim) * (dim x 1)
                    vDSP_mmul(buf.baseAddress!, 1, q, 1, out.baseAddress!.advanced(by: start), 1,
                              vDSP_Length(rows), 1, vDSP_Length(dim))
                }
            }
        }
        return sim
    }

    // MARK: lookup

    func pronunciation(of word: String) -> (word: String, phon: String)? {
        switch lookup[word.lowercased()] {
        case let row as Int: return (words[row], phons[row])
        case let pair as [String] where pair.count == 2: return (pair[0], pair[1])
        default: return nil
        }
    }

    /// The query itself, an inflection of it (love -> loves, lover) or a compound containing it.
    private func isVariant(_ qword: String, _ qphon: String, _ word: String, _ phon: String) -> Bool {
        let qp = Phonetics.bare(qphon), cp = Phonetics.bare(phon)
        if cp == qp { return true }
        for suffix in inflections where cp == qp + suffix || qp == cp + suffix { return true }
        let qw = Phonetics.letters(qword), cw = Phonetics.letters(word)
        return qw.count >= 3 && cw.count >= 3 && (cw.contains(qw) || qw.contains(cw))
    }

    func find(_ query: String, mode: RhymeMode = .all, k: Int = 10) throws -> [RhymeSuggestion] {
        guard let (word, phon) = pronunciation(of: query) else { throw RhymeError.notInDictionary(query) }
        let q = try encode(phon)
        let qRhyme = keyIDs["rhyme"]?[Phonetics.rhymeKey(phon)] ?? -1
        let qNear = keyIDs["near"]?[Phonetics.nearKey(phon)] ?? -1
        let qVowel = keyIDs["vowel"]?[Phonetics.stressedVowel(phon)] ?? -1
        let qSyllables = Float(Phonetics.syllables(phon))

        let sim = similarities(q)
        var rel = [Float](repeating: 0, count: count)
        for i in 0..<count {
            rel[i] = sim[i] + commonBonus * common[i] - syllablePenalty * abs(syllables[i] - qSyllables)
        }
        var order = (0..<count).map { vDSP_Length($0) }
        vDSP_vsorti(rel, &order, nil, vDSP_Length(count), -1)

        var picked: [Int] = []
        var seen = Set<String>()
        for o in order.prefix(pool) {
            let i = Int(o)
            let lower = words[i].lowercased()
            if !seen.insert(lower).inserted { continue }  // same spelling, another pronunciation
            if isVariant(word, phon, words[i], phons[i]) { continue }
            let perfect = rhyme[i] == qRhyme
            if (mode == .perfect && !perfect) || (mode == .near && perfect) { continue }
            picked.append(i)
        }
        let chosen = mode == .perfect ? Array(picked.prefix(k)) : mmr(picked, rel: rel, k: k)

        return chosen.map { i in
            let kind = rhyme[i] == qRhyme ? "perfect" : near[i] == qNear ? "near" : vowel[i] == qVowel ? "assonance" : "slant"
            return RhymeSuggestion(word: words[i], phon: phons[i], kind: kind, score: sim[i])
        }
    }

    /// Maximal marginal relevance: trade similarity to the query against similarity to what was
    /// already picked, so the list covers different endings (at most maxPerRhyme per exact rhyme).
    private func mmr(_ picked: [Int], rel: [Float], k: Int) -> [Int] {
        var chosen: [Int] = []
        var chosenVectors: [[Float]] = []
        var perRhyme: [Int: Int] = [:]
        var remaining = picked
        let remainingVectors = Dictionary(uniqueKeysWithValues: picked.map { ($0, vector($0)) })
        while !remaining.isEmpty && chosen.count < k {
            let scores: [Float] = remaining.map { i in
                var redundancy: Float = 0
                if !chosenVectors.isEmpty {
                    redundancy = -.infinity
                    for c in chosenVectors {
                        var dot: Float = 0
                        vDSP_dotpr(remainingVectors[i]!, 1, c, 1, &dot, vDSP_Length(dim))
                        redundancy = max(redundancy, dot)
                    }
                }
                return mmrLambda * rel[i] - (1 - mmrLambda) * redundancy
            }
            let ranked = scores.indices.sorted { scores[$0] > scores[$1] || (scores[$0] == scores[$1] && $0 < $1) }
            guard let j = ranked.first(where: { perRhyme[rhyme[remaining[$0]], default: 0] < maxPerRhyme }) else { break }
            let i = remaining.remove(at: j)
            chosen.append(i)
            chosenVectors.append(remainingVectors[i]!)
            perRhyme[rhyme[i], default: 0] += 1
        }
        return chosen
    }
}
