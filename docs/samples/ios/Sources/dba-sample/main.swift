import CryptoKit
import DbaClient
import Foundation

// Runs DbaClient from the command line (how CI tests this sample, on macOS). In an app the key comes
// from SecureEnclaveKeys.loadOrCreate(name:), AppAttest supplies the attestation, and the approval
// link opens in Safari.
//
//     DBA_ORIGIN=http://localhost:8787 bash docs/samples/ios/run.sh
/// Checks LocalFrames against spec/vectors/local-channels.json: read each case, then make it again.
func checkFrames(_ file: String) throws {
    let vectors = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: file))) as? [String: Any] ?? [:]
    let (qr, ble) = (vectors["qr"] as? [[String: Any]] ?? [], vectors["ble"] as? [[String: Any]] ?? [])
    for c in qr {
        let (frames, reader) = (c["frames"] as? [String] ?? [], LocalFrames.QrReader())
        var json: String?
        for frame in frames { json = try reader.add(frame) }
        guard let json, try LocalFrames.qrFrames(json, size: c["size"] as? Int ?? 0) == frames else { throw LocalFrames.Invalid(message: "QR case failed: \(c["name"] ?? "")") }
    }
    for c in ble {
        let chunks = (c["chunks"] as? [String] ?? []).map { text -> Data in
            let base64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            return Data(base64Encoded: base64 + String(repeating: "=", count: (4 - base64.count % 4) % 4)) ?? Data()
        }
        let reader = LocalFrames.BleReader()
        var json: String?
        for chunk in chunks { json = try reader.add(chunk) }
        guard let json, try LocalFrames.bleChunks(json, mtu: c["mtu"] as? Int ?? 23, seq: c["seq"] as? Int ?? 0) == chunks else { throw LocalFrames.Invalid(message: "Bluetooth case failed: \(c["name"] ?? "")") }
    }
    print("Local channel vectors: \(qr.count + ble.count) passed")
}

let origin = ProcessInfo.processInfo.environment["DBA_ORIGIN"] ?? "https://devicebasedauth.org"
let key = P256.Signing.PrivateKey() // a software key: CI machines have no Secure Enclave
let client = DbaClient(origin: origin, key: key)

do {
    if CommandLine.arguments.count > 1 { try checkFrames(CommandLine.arguments[1]) }
    // On an iPhone this challenge goes into AppAttest.attestation(for:challenge:appId:); App Attest
    // is unavailable here, so it is only fetched.
    print("Attestation challenge: \(try await client.attestationChallenge())")
    var credential = try await client.enroll(
        audiences: ["hashbin.org"],
        grants: [["actions": ["hashbin:content:write"]]],
        device: ["name": "iOS sample", "kind": "phone", "key_protection": "software"]
    ) { url in
        print("Ask the account owner to approve this device:")
        print(url)
        fflush(stdout)
    }
    let payload = credential.split(separator: ".")[1]
    let padded = payload.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + String(repeating: "=", count: (4 - payload.count % 4) % 4)
    let claims = try JSONSerialization.jsonObject(with: Data(base64Encoded: padded) ?? Data()) as? [String: Any] ?? [:]
    print("Approved. Credential id: \(claims["cid"] as? String ?? "?")")

    // devicebasedauth.org is itself a relying party, so ask it who we are.
    let me = try await client.call("GET", "\(client.origin)/api/v1/whoami", credential: credential)
    print("whoami: account \(me["account"] as? String ?? "?"), device \(me["device_id"] as? String ?? "?")")
    for description in me["descriptions"] as? [String] ?? [] { print(" - \(description)") }

    // Renew (same key) before expiry, e.g. at two thirds of the lifetime; keep the new credential.
    let cid = me["cid"] as? String ?? ""
    let renewed = try await client.call("POST", "\(client.origin)/api/v1/credentials/\(cid)/renew", credential: credential, body: [:])
    credential = renewed["credential"] as? String ?? credential
    print("Renewed: \(renewed["jti"] as? String ?? "?")")
} catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
