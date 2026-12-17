import ExpoModulesCore
import ImageIO
import RealityKit
import SceneKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// 3D scan of your own car, all on the phone (iOS 17 and later, iPhone with LiDAR).
///
/// capture      Apple's guided Object Capture screen; photos go to a temporary folder.
/// build        Blurs every number plate found in those photos, THEN reconstructs the model from the
///              blurred photos, so the plate is never in the model's texture. Then checks four views of
///              the finished model for a readable plate and refuses to keep it if one shows.
/// snapshot     A transparent PNG of the model from a given angle (used for the map icon).
/// CarModelView A live, turnable view of the saved model.
///
/// Nothing here uploads anything. The model lives in the app's documents folder.
public class CarScanModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CarScan")
    Events("onProgress")

    Function("isSupported") { () -> Bool in
      // ObjectCaptureSession.isSupported is main actor isolated; read it on the main thread.
      let read: () -> Bool = {
        if #available(iOS 17.0, *) { return MainActor.assumeIsolated { ObjectCaptureSession.isSupported } }
        return false
      }
      return Thread.isMainThread ? read() : DispatchQueue.main.sync(execute: read)
    }

    AsyncFunction("capture") { (promise: Promise) in
      DispatchQueue.main.async {
        if #available(iOS 17.0, *) {
          CarScanCore.presentCapture(promise: promise)
        } else {
          promise.reject("ERR_SCAN_UNSUPPORTED", "3D scanning needs iOS 17 and an iPhone with LiDAR.")
        }
      }
    }

    AsyncFunction("build") { (folder: String, id: String, promise: Promise) in
      DispatchQueue.global(qos: .userInitiated).async {
        if #available(iOS 17.0, *) {
          Task {
            do {
              let result = try await CarScanCore.build(folder: folder, id: id) { [weak self] fraction in
                self?.sendEvent("onProgress", ["stage": fraction.stage, "fraction": fraction.value])
              }
              promise.resolve(result)
            } catch {
              promise.reject("ERR_SCAN_BUILD", error.localizedDescription)
            }
          }
        } else {
          promise.reject("ERR_SCAN_UNSUPPORTED", "3D scanning needs iOS 17 and an iPhone with LiDAR.")
        }
      }
    }

    AsyncFunction("snapshot") { (id: String, yaw: Double, pitch: Double, size: Int, promise: Promise) in
      DispatchQueue.main.async {
        do {
          promise.resolve(try CarScanCore.snapshotSaved(id: id, yaw: yaw, pitch: pitch, size: size))
        } catch {
          promise.reject("ERR_SCAN_SNAPSHOT", error.localizedDescription)
        }
      }
    }

    Function("deleteModel") { (id: String) -> Void in
      let url = CarScanCore.modelURL(id: id)
      // A scan is the only file in its folder (the first scan lives in car-scan/ itself and is just the model).
      try? FileManager.default.removeItem(at: id == CarScanCore.legacyId ? url : url.deletingLastPathComponent())
    }

    Function("modelPath") { (id: String) -> String? in
      let url = CarScanCore.modelURL(id: id, create: false)
      return FileManager.default.fileExists(atPath: url.path) ? url.absoluteString : nil
    }

    View(CarModelView.self) {
      Prop("uri") { (view: CarModelView, uri: String) in
        view.load(uri: uri)
      }
      Prop("yaw") { (view: CarModelView, yaw: Double) in
        view.setYaw(yaw)
      }
    }
  }
}

enum CarScanError: LocalizedError {
  case noFrames
  case plateStillVisible
  case noModel
  case failed(String)

  var errorDescription: String? {
    switch self {
    case .noFrames: return "No photos were captured."
    case .plateStillVisible: return "A number plate could still be read on the model, so it was not kept. Scan again, with the plates in clear view for part of the walk round."
    case .noModel: return "There is no saved scan."
    case .failed(let m): return m
    }
  }
}

struct ScanProgress {
  let stage: String
  let value: Double
}

enum CarScanCore {
  /// The first version kept one scan at car-scan/car.usdz. It keeps that id so nothing is lost.
  static let legacyId = "legacy"

  /// Each saved vehicle is car-scan/<id>/car.usdz.
  static func modelURL(id: String, create: Bool = true) -> URL {
    let root = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("car-scan", isDirectory: true)
    if id == legacyId { return root.appendingPathComponent("car.usdz") }
    let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" }
    let dir = root.appendingPathComponent(safe.isEmpty ? "scan" : safe, isDirectory: true)
    if create { try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
    return dir.appendingPathComponent("car.usdz")
  }

  static func topController() -> UIViewController? {
    let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first { $0.activationState == .foregroundActive }
    var top = scene?.windows.first { $0.isKeyWindow }?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  // MARK: Capture

  @available(iOS 17.0, *)
  static func presentCapture(promise: Promise) {
    guard let host = topController() else {
      promise.reject("ERR_SCAN_CAPTURE", "Could not open the camera.")
      return
    }
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("car-scan-" + UUID().uuidString, isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var controller: UIHostingController<CaptureScreen>?
    let screen = CaptureScreen(folder: folder) { outcome in
      controller?.dismiss(animated: true) {
        switch outcome {
        case .done:
          promise.resolve(["folder": folder.path])
        case .cancelled:
          try? FileManager.default.removeItem(at: folder)
          promise.reject("ERR_SCAN_CANCELLED", "Scan cancelled.")
        case .failed(let message):
          try? FileManager.default.removeItem(at: folder)
          promise.reject("ERR_SCAN_CAPTURE", message)
        }
      }
    }
    let hosting = UIHostingController(rootView: screen)
    hosting.modalPresentationStyle = .fullScreen
    controller = hosting
    host.present(hosting, animated: true)
  }

  // MARK: Build

  @available(iOS 17.0, *)
  static func build(folder: String, id: String, progress: @escaping (ScanProgress) -> Void) async throws -> [String: Any] {
    let dir = URL(fileURLWithPath: folder, isDirectory: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
    let frames = names.filter { ["heic", "heif", "jpg", "jpeg"].contains(($0 as NSString).pathExtension.lowercased()) }.sorted()
    guard !frames.isEmpty else { throw CarScanError.noFrames }

    // 1. Blur the plates in every photo before anything is built from them.
    var blurred = 0
    for (i, name) in frames.enumerated() {
      if try redactFrame(at: dir.appendingPathComponent(name)) { blurred += 1 }
      progress(ScanProgress(stage: "plates", value: Double(i + 1) / Double(frames.count)))
    }

    // 2. Build the model on the phone from the blurred photos.
    // Build into a hidden file and swap it in only after the check passes, so a failed re-scan keeps the previous model.
    let out = modelURL(id: id)
    let building = out.deletingLastPathComponent().appendingPathComponent(".building-" + out.lastPathComponent)
    try? FileManager.default.removeItem(at: building)
    defer { try? FileManager.default.removeItem(at: building) }
    let session = try PhotogrammetrySession(input: dir, configuration: PhotogrammetrySession.Configuration())
    try session.process(requests: [.modelFile(url: building, detail: .reduced)])
    var done = false
    for try await output in session.outputs {
      switch output {
      case .requestProgress(_, let fraction):
        progress(ScanProgress(stage: "model", value: min(fraction, 0.99)))
      case .requestError(_, let error):
        throw CarScanError.failed(error.localizedDescription)
      case .requestComplete, .processingComplete:
        // The model file is written at requestComplete. Do not wait for the stream to close: it can
        // stay open and left the screen sitting at 100%.
        done = true
      case .processingCancelled:
        throw CarScanError.failed("The model build was cancelled.")
      default:
        continue
      }
      if done { break }
    }
    session.cancel()
    guard FileManager.default.fileExists(atPath: building.path) else { throw CarScanError.noModel }

    // 3. Check the finished model from four sides. A plate that is still readable means it is not kept.
    progress(ScanProgress(stage: "check", value: 0))
    var seen = false
    for (i, yaw) in [0.0, 90.0, 180.0, 270.0].enumerated() {
      let found = try await MainActor.run { () -> Bool in
        let png = try snapshot(url: building, yaw: yaw, pitch: 8, size: 1400)
        defer { try? FileManager.default.removeItem(at: png) }
        let result = try PlateRedactorCore.detect(uri: png.absoluteString)
        if let boxes = result["boxes"] as? [[String: Double]], !boxes.isEmpty { return true }
        return false
      }
      if found { seen = true }
      progress(ScanProgress(stage: "check", value: Double(i + 1) / 4.0))
    }
    if seen {
      throw CarScanError.plateStillVisible
    }
    if FileManager.default.fileExists(atPath: out.path) {
      _ = try FileManager.default.replaceItemAt(out, withItemAt: building)
    } else {
      try FileManager.default.moveItem(at: building, to: out)
    }
    return ["uri": out.absoluteString, "framesWithPlates": blurred, "frames": frames.count]
  }

  /// Blurs plates on one captured photo in place, keeping its orientation, depth map and file name
  /// (the reconstruction needs them). GPS is dropped. Returns true when a plate was found.
  static func redactFrame(at url: URL) throws -> Bool {
    let found = try PlateRedactorCore.detect(uri: url.absoluteString)
    guard let boxes = found["boxes"] as? [[String: Double]], !boxes.isEmpty else { return false }
    guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
          let type = CGImageSourceGetType(src),
          let raw = CGImageSourceCreateImageAtIndex(src, 0, nil) else { throw PlateRedactorError.cannotOpen }
    var props = (CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]) ?? [:]
    let orientation = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
    props.removeValue(forKey: kCGImagePropertyGPSDictionary)

    let rawBoxes = boxes.map { toSensorSpace($0, orientation: orientation) }
    let base = CIImage(cgImage: raw)
    let output = try PlateRedactorCore.apply(boxes: rawBoxes, fill: false, to: base, width: Double(raw.width), height: Double(raw.height))
    guard let rendered = CIContext().createCGImage(output, from: base.extent) else { throw PlateRedactorError.cannotRender }

    let tmp = url.deletingLastPathComponent().appendingPathComponent(".redact-" + url.lastPathComponent)
    guard let dest = CGImageDestinationCreateWithURL(tmp as CFURL, type, 1, nil) else { throw PlateRedactorError.cannotWrite }
    CGImageDestinationAddImage(dest, rendered, props as CFDictionary)
    for aux in [kCGImageAuxiliaryDataTypeDepth, kCGImageAuxiliaryDataTypeDisparity] {
      if let info = CGImageSourceCopyAuxiliaryDataInfoAtIndex(src, 0, aux) {
        CGImageDestinationAddAuxiliaryDataInfo(dest, aux, info)
      }
    }
    guard CGImageDestinationFinalize(dest) else { throw PlateRedactorError.cannotWrite }
    _ = try FileManager.default.replaceItemAt(url, withItemAt: tmp)
    return true
  }

  /// A box on the upright photo (0...1, top-left origin) to the same box on the stored pixels,
  /// which the camera writes rotated and marks with an EXIF orientation.
  static func toSensorSpace(_ b: [String: Double], orientation: UInt32) -> [String: Double] {
    let x = b["x"] ?? 0, y = b["y"] ?? 0, w = b["w"] ?? 0, h = b["h"] ?? 0
    func map(_ u: Double, _ v: Double) -> (Double, Double) {
      switch orientation {
      case 3: return (1 - u, 1 - v)
      case 6: return (v, 1 - u)
      case 8: return (1 - v, u)
      default: return (u, v)
      }
    }
    let p = map(x, y), q = map(x + w, y + h)
    return ["x": min(p.0, q.0), "y": min(p.1, q.1), "w": abs(q.0 - p.0), "h": abs(q.1 - p.1)]
  }

  // MARK: Snapshots

  /// Frames the model: camera on a sphere around it, looking at its centre.
  static func scene(for url: URL, yaw: Double, pitch: Double) throws -> (SCNScene, SCNNode) {
    let scene = try SCNScene(url: url, options: nil)
    scene.background.contents = UIColor.clear
    let (minV, maxV) = scene.rootNode.boundingBox
    let centre = SCNVector3((minV.x + maxV.x) / 2, (minV.y + maxV.y) / 2, (minV.z + maxV.z) / 2)
    let radius = max(max(maxV.x - minV.x, maxV.y - minV.y), maxV.z - minV.z)
    let camera = SCNCamera()
    camera.fieldOfView = 35
    camera.zNear = Double(radius) * 0.05
    camera.zFar = Double(radius) * 10
    let node = SCNNode()
    node.camera = camera
    let d = Double(radius) * 1.9
    let yawR = yaw * .pi / 180, pitchR = pitch * .pi / 180
    node.position = SCNVector3(
      Float(Double(centre.x) + d * cos(pitchR) * sin(yawR)),
      Float(Double(centre.y) + d * sin(pitchR)),
      Float(Double(centre.z) + d * cos(pitchR) * cos(yawR)))
    node.look(at: centre)
    scene.rootNode.addChildNode(node)
    let light = SCNLight()
    light.type = .ambient
    light.intensity = 900
    let lightNode = SCNNode()
    lightNode.light = light
    scene.rootNode.addChildNode(lightNode)
    return (scene, node)
  }

  static func snapshot(url: URL, yaw: Double, pitch: Double, size: Int) throws -> URL {
    guard FileManager.default.fileExists(atPath: url.path) else { throw CarScanError.noModel }
    let (scene, camera) = try scene(for: url, yaw: yaw, pitch: pitch)
    guard let device = MTLCreateSystemDefaultDevice() else { throw PlateRedactorError.cannotRender }
    let renderer = SCNRenderer(device: device, options: nil)
    renderer.scene = scene
    renderer.pointOfView = camera
    renderer.autoenablesDefaultLighting = true
    let image = renderer.snapshot(atTime: 0, with: CGSize(width: size, height: size), antialiasingMode: .multisampling4X)
    guard let data = image.pngData() else { throw PlateRedactorError.cannotWrite }
    let out = FileManager.default.temporaryDirectory.appendingPathComponent("car-" + UUID().uuidString + ".png")
    try data.write(to: out)
    return out
  }

  /// Snapshot of the saved model. The caller (JS) checks it for plates again before using it.
  static func snapshotSaved(id: String, yaw: Double, pitch: Double, size: Int) throws -> [String: Any] {
    let out = try snapshot(url: modelURL(id: id, create: false), yaw: yaw, pitch: pitch, size: max(256, min(size, 2048)))
    return ["uri": out.absoluteString]
  }
}

// MARK: Live view

/// A turnable view of the saved model (drag to turn, pinch to zoom).
class CarModelView: ExpoView {
  private let scn = SCNView()
  private var loaded: String?
  private var yaw = 25.0

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    scn.backgroundColor = .clear
    scn.allowsCameraControl = true
    scn.autoenablesDefaultLighting = true
    scn.antialiasingMode = .multisampling4X
    addSubview(scn)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    scn.frame = bounds
  }

  func setYaw(_ value: Double) {
    guard value != yaw else { return }
    yaw = value
    if let uri = loaded { loaded = nil; load(uri: uri) }
  }

  func load(uri: String) {
    guard loaded != uri, let url = URL(string: uri) else { return }
    loaded = uri
    // A three-quarter view from a little above, like the driving view will use.
    if let (scene, camera) = try? CarScanCore.scene(for: url, yaw: yaw, pitch: 18) {
      scn.scene = scene
      scn.pointOfView = camera
    }
  }
}

// MARK: Capture screen

@available(iOS 17.0, *)
enum CaptureOutcome {
  case done
  case cancelled
  case failed(String)
}

@available(iOS 17.0, *)
struct CaptureScreen: View {
  let folder: URL
  let finish: (CaptureOutcome) -> Void
  @State private var session = ObjectCaptureSession()
  @State private var reported = false

  var body: some View {
    ZStack {
      ObjectCaptureView(session: session)
      VStack {
        HStack {
          Button("Cancel") { end(.cancelled) }
            .padding(10).background(.ultraThinMaterial, in: Capsule())
          Spacer()
        }
        .padding()
        Spacer()
        Text(hint).font(.callout).multilineTextAlignment(.center)
          .padding(10).background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 12))
          .padding(.horizontal)
        action.padding(.bottom, 24)
      }
    }
    .onAppear {
      var config = ObjectCaptureSession.Configuration()
      config.isOverCaptureEnabled = true
      session.start(imagesDirectory: folder, configuration: config)
    }
    .onChange(of: session.state) { _, state in
      switch state {
      case .completed: end(.done)
      case .failed(let error): end(.failed(error.localizedDescription))
      default: break
      }
    }
  }

  private var hint: String {
    switch session.state {
    case .ready: return "Stand about 2 metres from the car with all of it in the frame. Number plates are blurred on your phone before the model is built."
    case .detecting: return "Aim at the middle of the car from about 3 metres, so the box sits on the car. If it is on the wrong thing, tap Reset box. Drag the box edges until it covers the whole car, then tap Start capture."
    case .capturing:
      if session.userCompletedScanPass { return "Lap complete. Tap Another lap to scan again from higher or lower so the roof and sills fill in, or tap Finish." }
      return "Walk slowly all the way round, keeping the whole car in view. Dots fill in where the car has been seen. Go round again at a different height if parts stay empty."
    case .finishing: return "Finishing."
    default: return "One moment."
    }
  }

  @ViewBuilder private var action: some View {
    switch session.state {
    case .ready:
      Button("Continue") { _ = session.startDetecting() }.buttonStyle(.borderedProminent)
    case .detecting:
      HStack(spacing: 12) {
        Button("Reset box") { session.resetDetection() }.buttonStyle(.bordered)
        Button("Start capture") { session.startCapturing() }.buttonStyle(.borderedProminent)
      }
    case .capturing:
      HStack(spacing: 12) {
        if session.userCompletedScanPass {
          Button("Another lap") { session.beginNewScanPass() }.buttonStyle(.bordered)
        }
        Button("Finish") { session.finish() }.buttonStyle(.borderedProminent)
      }
    default:
      EmptyView()
    }
  }

  private func end(_ outcome: CaptureOutcome) {
    guard !reported else { return }
    reported = true
    if case .cancelled = outcome { session.cancel() }
    finish(outcome)
  }
}
