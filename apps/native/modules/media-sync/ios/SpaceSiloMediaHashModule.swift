import CryptoKit
import ExpoModulesCore
import Foundation
import Photos

public class SpaceSiloMediaHashModule: Module {
  private static let reader: OperationQueue = {
    let queue = OperationQueue()
    queue.name = "SpaceSilo.mediaHash"
    queue.qualityOfService = .utility
    queue.maxConcurrentOperationCount = 2
    return queue
  }()
  private let lock = NSLock()
  private var active = Set<Int>()

  public func definition() -> ModuleDefinition {
    Name("SpaceSiloMediaHash")

    AsyncFunction("hash") { (id: Int, uri: String, size: Double, assetId: String, modified: Double?, promise: Promise) in
      self.lock.withLock { _ = self.active.insert(id) }
      Self.reader.addOperation {
        let digest = try? hashLocal(uri, size, assetId, modified) {
          !self.lock.withLock { self.active.contains(id) }
        }
        self.lock.withLock { _ = self.active.remove(id) }
        promise.resolve(digest)
      }
    }

    AsyncFunction("cancel") { (id: Int) in
      self.lock.withLock { _ = self.active.remove(id) }
    }
    OnDestroy {
      self.lock.withLock { self.active.removeAll() }
    }
  }
}

private func sameVersion(_ a: stat, _ b: stat) -> Bool {
  a.st_dev == b.st_dev && a.st_ino == b.st_ino && a.st_size == b.st_size &&
    a.st_mtimespec.tv_sec == b.st_mtimespec.tv_sec && a.st_mtimespec.tv_nsec == b.st_mtimespec.tv_nsec &&
    a.st_ctimespec.tv_sec == b.st_ctimespec.tv_sec && a.st_ctimespec.tv_nsec == b.st_ctimespec.tv_nsec
}

private func hashLocal(
  _ uri: String, _ size: Double, _ assetId: String, _ modified: Double?, canceled: () -> Bool
) throws -> String? {
  guard !canceled(), let url = URL(string: uri), url.isFileURL else { return nil }
  let file = try FileHandle(forReadingFrom: url)
  defer { try? file.close() }
  var before = stat()
  guard fstat(file.fileDescriptor, &before) == 0, Double(before.st_size) == size else { return nil }

  var hash = SHA256()
  var total: Int64 = 0
  while !canceled() {
    let count = try autoreleasepool {
      guard let data = try file.read(upToCount: 256 * 1024) else { return 0 }
      hash.update(data: data)
      return data.count
    }
    if count == 0 { break }
    total += Int64(count)
    guard total <= before.st_size else { return nil }
  }
  var after = stat()
  guard !canceled(), total == before.st_size, stat(url.path, &after) == 0,
        sameVersion(before, after) else { return nil }

  // A Live Photo movie is a temporary export. Check its parent for edits and revoked access.
  guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil).firstObject,
        asset.modificationDate.map({ $0.timeIntervalSince1970 * 1000 }) == modified,
        !canceled() else { return nil }
  return hash.finalize().map { String(format: "%02x", $0) }.joined()
}
