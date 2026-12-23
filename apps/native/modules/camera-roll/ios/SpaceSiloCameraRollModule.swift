import ExpoModulesCore
import Photos

public class SpaceSiloCameraRollModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpaceSiloCameraRoll")

    View(CameraRollImageView.self) {
      Events("onError", "onPreviewSize")
      Prop("asset") { (view: CameraRollImageView, asset: CameraRollImage?) in
        view.asset = asset
      }
    }

    AsyncFunction("cameraRollMembers") { (ids: [String]) -> [[String: Any]] in
      let access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      guard access == .authorized || access == .limited, ids.count <= 100,
            let collection = sourceCollection(nil) else { return [] }
      return libraryEntries(ids, in: collection, albumId: nil)
    }

    AsyncFunction("cameraRollTimeline") { (_: String?) -> [String: Any] in
      let access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      guard access == .authorized || access == .limited,
            let collection = sourceCollection(nil) else {
        throw NSError(domain: "SpaceSiloCameraRoll", code: 1)
      }
      let options = PHFetchOptions()
      options.includeAssetSourceTypes = .typeUserLibrary
      options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      let assets = PHAsset.fetchAssets(in: collection, options: options)
      var ids = [String]()
      var dates = [Double]()
      var sizes = [Double]()
      var live = [String]()
      assets.enumerateObjects { asset, _, _ in
        guard !asset.mediaSubtypes.contains(.photoScreenshot),
              [.image, .video, .unknown].contains(asset.mediaType) else { return }
        ids.append(asset.localIdentifier)
        sizes.append(autoreleasepool {
          let resource = PHAssetResource.assetResources(for: asset).first
          return (resource?.value(forKey: "fileSize") as? NSNumber)?.doubleValue ?? 0
        })
        dates.append(((asset.creationDate ?? asset.modificationDate)?.timeIntervalSince1970 ?? 0) * 1000)
        if asset.mediaSubtypes.contains(.photoLive) { live.append(asset.localIdentifier) }
      }
      return ["ids": ids, "dates": dates, "sizes": sizes, "live": live]
    }

    // PhotoKit cannot predicate on resource names. Inspect only metadata once
    // per collection and pass potential siblings to the shared grouping code.
    AsyncFunction("companionCandidates") { (albumId: String?) -> [[String: Any]] in
      let access = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      guard access == .authorized || access == .limited,
            let collection = sourceCollection(albumId) else {
        throw NSError(domain: "SpaceSiloCameraRoll", code: 1)
      }
      let options = PHFetchOptions()
      options.includeAssetSourceTypes = .typeUserLibrary
      let versions = PhotoVersions.snapshot()
      let assets = PHAsset.fetchAssets(in: collection, options: options)
      var first: [String: Int] = [:]
      var matches = IndexSet()
      assets.enumerateObjects { asset, index, _ in
        autoreleasepool {
          guard let name = PHAssetResource.assetResources(for: asset).first?.originalFilename else { return }
          let prefix = name.prefix(while: { $0 != "." }).lowercased()
          if let other = first[prefix] {
            matches.insert(other)
            matches.insert(index)
          } else {
            first[prefix] = index
          }
        }
      }
      return matches.compactMap { libraryEntry(assets.object(at: $0), albumId, versions) }
    }

    AsyncFunction("libraryChanges") { (previous: String?, albumId: String?) -> [String: Any]? in
      guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized,
            let collection = sourceCollection(albumId) else { return nil }
      // Membership of a date-based smart album can change without any edit.
      if albumId != nil && collection.assetCollectionType == .smartAlbum { return nil }
      let library = PHPhotoLibrary.shared()
      let current = library.currentChangeToken
      let encoded = try NSKeyedArchiver.archivedData(withRootObject: current, requiringSecureCoding: true)
      var result: [String: Any] = ["token": encoded.base64EncodedString()]
      guard let previous, let data = Data(base64Encoded: previous),
            let token = try? NSKeyedUnarchiver.unarchivedObject(ofClass: PHPersistentChangeToken.self, from: data)
      else { return result }

      var ids = Set<String>()
      do {
        for change in try library.fetchPersistentChanges(since: token) {
          if let albumId {
            // Membership can change without an asset edit. Re-enumerate that collection.
            let albums = try change.changeDetails(for: .assetCollection)
            if albums.updatedLocalIdentifiers.contains(albumId) ||
               albums.deletedLocalIdentifiers.contains(albumId) ||
               albums.insertedLocalIdentifiers.contains(albumId) { return result }
          }
          let assets = try change.changeDetails(for: .asset)
          guard assets.deletedLocalIdentifiers.isEmpty else { return result }
          ids.formUnion(assets.insertedLocalIdentifiers)
          ids.formUnion(assets.updatedLocalIdentifiers)
          if ids.count > 100 { return result }
        }
      } catch {
        // Expired history can only seed a new complete pass.
        return result
      }

      result["assets"] = libraryEntries(Array(ids), in: collection, albumId: albumId)
      result["changedIds"] = Array(ids)
      return result
    }

    // The legacy Expo album API rejects limited access and only exposes localized album titles.
    AsyncFunction("getAssets") { (limit: Int, cursor: String?, albumId: String?) -> [String: Any] in
      let authorization = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      let collection = sourceCollection(albumId)
      guard authorization == .authorized || authorization == .limited,
            let collection else {
        throw NSError(domain: "SpaceSiloCameraRoll", code: 1)
      }

      let options = PHFetchOptions()
      options.includeAssetSourceTypes = .typeUserLibrary
      options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      let versions = PhotoVersions.snapshot()
      let assets = PHAsset.fetchAssets(in: collection, options: options)
      var index = 0
      if let cursor {
        guard let previous = PHAsset.fetchAssets(withLocalIdentifiers: [cursor], options: nil).firstObject else {
          throw NSError(domain: "SpaceSiloCameraRoll", code: 2)
        }
        let previousIndex = assets.index(of: previous)
        guard previousIndex != NSNotFound else { throw NSError(domain: "SpaceSiloCameraRoll", code: 2) }
        index = previousIndex + 1
      }

      var page: [[String: Any]] = []
      while index < assets.count && page.count < limit {
        let asset = assets.object(at: index)
        index += 1
        if let entry = libraryEntry(asset, albumId, versions) { page.append(entry) }
      }
      var result: [String: Any] = ["assets": page, "hasNextPage": index < assets.count]
      result["endCursor"] = page.last?["id"]
      return result
    }
  }
}

// A global PhotoKit token is not an asset version. Remember only the exceptions
// since a common baseline, separately from every backup scope's checkpoint.
private struct PhotoVersions: Codable {
  private static let key = "SpaceSilo.photoVersions"
  private static let lock = NSLock()
  private var token: Data
  private var baseline = UUID().uuidString
  private var edits: [String: String] = [:]

  func version(_ id: String) -> String { edits[id] ?? baseline }

  static func snapshot() -> PhotoVersions? {
    lock.withLock {
      let defaults = UserDefaults.standard
      let library = PHPhotoLibrary.shared()
      guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
        defaults.removeObject(forKey: key)
        return nil
      }
      let current = library.currentChangeToken
      guard let data = try? NSKeyedArchiver.archivedData(withRootObject: current, requiringSecureCoding: true)
      else {
        defaults.removeObject(forKey: key)
        return nil
      }
      var next = PhotoVersions(token: data)
      if let saved = defaults.data(forKey: key),
         var previous = try? PropertyListDecoder().decode(PhotoVersions.self, from: saved),
         let since = try? NSKeyedUnarchiver.unarchivedObject(ofClass: PHPersistentChangeToken.self, from: previous.token) {
        if since == current { return previous }
        do {
          let revision = UUID().uuidString
          for change in try library.fetchPersistentChanges(since: since) {
            let assets = try change.changeDetails(for: .asset)
            for id in assets.updatedLocalIdentifiers.union(assets.insertedLocalIdentifiers).union(assets.deletedLocalIdentifiers) {
              previous.edits[id] = revision
            }
            if previous.edits.count > 4096 { break }
          }
          if previous.edits.count <= 4096 {
            previous.token = data
            next = previous
          }
        } catch {
          // A history gap invalidates every old version, even at identical sizes and dates.
        }
      }
      defaults.set(try? PropertyListEncoder().encode(next), forKey: key)
      return next
    }
  }
}

private func sourceCollection(_ albumId: String?) -> PHAssetCollection? {
  let collection: PHAssetCollection?
  if let albumId {
    collection = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [albumId], options: nil).firstObject
  } else {
    collection = PHAssetCollection.fetchAssetCollections(
      with: .smartAlbum, subtype: .smartAlbumUserLibrary, options: nil
    ).firstObject
  }
  return collection
}

private func libraryEntries(_ ids: [String], in collection: PHAssetCollection, albumId: String?) -> [[String: Any]] {
  guard !ids.isEmpty else { return [] }
  let options = PHFetchOptions()
  options.includeAssetSourceTypes = .typeUserLibrary
  options.predicate = NSPredicate(format: "localIdentifier IN %@", ids)
  let versions = PhotoVersions.snapshot()
  let assets = PHAsset.fetchAssets(in: collection, options: options)
  var entries: [[String: Any]] = []
  assets.enumerateObjects { asset, _, _ in
    if let entry = libraryEntry(asset, albumId, versions) { entries.append(entry) }
  }
  return entries
}

private func libraryEntry(_ asset: PHAsset, _ albumId: String?, _ versions: PhotoVersions?) -> [String: Any]? {
  if albumId == nil && asset.mediaSubtypes.contains(.photoScreenshot) { return nil }
  let mediaType: String
  switch asset.mediaType {
  case .image: mediaType = "photo"
  case .video: mediaType = "video"
  case .unknown: mediaType = "unknown"
  default: return nil
  }
  let resources = PHAssetResource.assetResources(for: asset)
  var entry: [String: Any] = [
    "id": asset.localIdentifier,
    "uri": "ph://\(asset.localIdentifier)",
    "filename": resources.first?.originalFilename ?? "",
    "mediaType": mediaType,
    "mediaSubtypes": asset.mediaSubtypes.contains(.photoLive) ? ["livePhoto"] : [],
    "width": asset.pixelWidth,
    "height": asset.pixelHeight,
    "duration": asset.duration
  ]
  if let size = resources.first?.value(forKey: "fileSize") as? NSNumber {
    entry["size"] = size.doubleValue
  }
  entry["changeVersion"] = versions?.version(asset.localIdentifier)
  if let video = resources.first(where: { $0.type == .pairedVideo }),
     let size = video.value(forKey: "fileSize") as? NSNumber {
    entry["pairedSize"] = size.doubleValue
  }
  entry["creationTime"] = asset.creationDate.map { $0.timeIntervalSince1970 * 1000 }
  entry["modificationTime"] = asset.modificationDate.map { $0.timeIntervalSince1970 * 1000 }
  return entry
}
