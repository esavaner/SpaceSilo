import ExpoModulesCore
import Photos
import UIKit

struct CameraRollImage: Record {
  @Field var id: String = ""
  @Field var version: String = ""
  @Field var preview: Bool = false
}

final class CameraRollImageView: ExpoView {
  private static let manager = PHCachingImageManager()
  private static let thumbnails = NSMapTable<NSString, UIImage>.strongToWeakObjects()

  private let image = UIImageView()
  private var request = PHInvalidImageRequestID
  private var generation = 0
  private var target = CGSize.zero
  let onError = EventDispatcher()
  var asset: CameraRollImage? {
    didSet {
      guard asset?.version != oldValue?.version || asset?.preview != oldValue?.preview else { return }
      cancel()
      image.image = nil
      setNeedsLayout()
    }
  }

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    image.clipsToBounds = true
    addSubview(image)
  }

  private func cancel() {
    generation += 1
    target = .zero
    if request != PHInvalidImageRequestID {
      Self.manager.cancelImageRequest(request)
      request = PHInvalidImageRequestID
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil { cancel() } else { setNeedsLayout() }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    image.frame = bounds
    guard let asset, let window, !bounds.isEmpty else { return }
    let scale = window.screen.scale
    let size = CGSize(width: bounds.width * scale, height: bounds.height * scale)
    guard size != target else { return }
    cancel()
    target = size
    image.contentMode = asset.preview ? .scaleAspectFit : .scaleAspectFill
    guard let photo = PHAsset.fetchAssets(withLocalIdentifiers: [asset.id], options: nil).firstObject else {
      image.image = nil
      onError()
      return
    }
    let key = asset.version as NSString
    if let tile = Self.thumbnails.object(forKey: key) {
      image.image = tile
      if !asset.preview { return }
    }
    let options = PHImageRequestOptions()
    options.isNetworkAccessAllowed = false
    options.deliveryMode = .opportunistic
    options.resizeMode = .exact
    let current = generation
    request = Self.manager.requestImage(
      for: photo, targetSize: size, contentMode: asset.preview ? .aspectFit : .aspectFill, options: options
    ) { [weak self] result, info in
      DispatchQueue.main.async {
        guard let self, self.generation == current, info?[PHImageCancelledKey] as? Bool != true else { return }
        let degraded = info?[PHImageResultIsDegradedKey] as? Bool == true
        if let result, !degraded || self.image.image == nil {
          self.image.image = result
          if !asset.preview {
            Self.thumbnails.setObject(result, forKey: key)
          }
        }
        if (result == nil && !degraded) || (asset.preview && degraded && info?[PHImageResultIsInCloudKey] as? Bool == true) {
          self.onError()
        }
      }
    }
  }
}
