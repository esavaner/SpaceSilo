import ExpoModulesCore
import Photos

public class SpaceSiloCameraRollModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SpaceSiloCameraRoll")

    // The legacy Expo album API rejects limited access and only exposes localized album titles.
    AsyncFunction("getAssets") { (limit: Int, cursor: String?) -> [String: Any] in
      let authorization = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      guard authorization == .authorized || authorization == .limited,
            let roll = PHAssetCollection.fetchAssetCollections(
              with: .smartAlbum, subtype: .smartAlbumUserLibrary, options: nil
            ).firstObject else {
        return ["assets": [], "hasNextPage": false]
      }

      let options = PHFetchOptions()
      options.includeAssetSourceTypes = .typeUserLibrary
      options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
      let assets = PHAsset.fetchAssets(in: roll, options: options)
      var index = 0
      if let cursor,
         let previous = PHAsset.fetchAssets(withLocalIdentifiers: [cursor], options: nil).firstObject {
        let previousIndex = assets.index(of: previous)
        if previousIndex != NSNotFound {
          index = previousIndex + 1
        }
      }

      var page: [[String: Any]] = []
      while index < assets.count && page.count < limit {
        let asset = assets.object(at: index)
        index += 1
        if asset.mediaSubtypes.contains(.photoScreenshot) { continue }
        let mediaType: String
        switch asset.mediaType {
        case .image: mediaType = "photo"
        case .video: mediaType = "video"
        case .unknown: mediaType = "unknown"
        default: continue
        }
        var entry: [String: Any] = [
          "id": asset.localIdentifier,
          "uri": "ph://\(asset.localIdentifier)",
          "filename": PHAssetResource.assetResources(for: asset).first?.originalFilename ?? "",
          "mediaType": mediaType,
          "mediaSubtypes": asset.mediaSubtypes.contains(.photoLive) ? ["livePhoto"] : [],
          "width": asset.pixelWidth,
          "height": asset.pixelHeight,
          "duration": asset.duration
        ]
        entry["creationTime"] = asset.creationDate.map { $0.timeIntervalSince1970 * 1000 }
        entry["modificationTime"] = asset.modificationDate.map { $0.timeIntervalSince1970 * 1000 }
        page.append(entry)
      }
      var result: [String: Any] = ["assets": page, "hasNextPage": index < assets.count]
      result["endCursor"] = page.last?["id"]
      return result
    }
  }
}
