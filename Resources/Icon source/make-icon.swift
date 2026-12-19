// Makes the app icon and the sidebar logo from owl-original.jpg. Run it after changing the picture:
//   swift "Resources/Icon source/make-icon.swift"
// It writes Resources/AppIcon.icns and Resources/WebUI/app-icon.png.
import AppKit
import ImageIO

let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
let resources = here.deletingLastPathComponent()
let rgb = CGColorSpace(name: CGColorSpace.sRGB)!

func context(_ w: Int, _ h: Int) -> CGContext {
    let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: rgb,
                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    c.interpolationQuality = .high
    return c
}

// 1. The picture without its white surround and rounded corners, on one even brown
let src = CGImageSourceCreateWithURL(here.appendingPathComponent("owl-original.jpg") as CFURL, nil)!
let original = CGImageSourceCreateImageAtIndex(src, 0, nil)!
let w = original.width, h = original.height
let full = context(w, h)
full.draw(original, in: CGRect(x: 0, y: 0, width: w, height: h))
let px = full.data!.bindMemory(to: UInt8.self, capacity: w * h * 4)
let brown: [Double] = [94, 45, 27]
func set(_ i: Int, _ v: [Double]) { for k in 0..<3 { px[i + k] = UInt8(max(0, min(255, v[k].rounded()))) } }

// Everything connected to the picture's edge without crossing the brown card is the surround
func isCard(_ i: Int) -> Bool { Int(px[i]) + Int(px[i + 1]) + Int(px[i + 2]) < 200 }
var outside = [Bool](repeating: false, count: w * h)
var queue = [0, w - 1, (h - 1) * w, h * w - 1]
queue.forEach { outside[$0] = true }
while let p = queue.popLast() {
    let x = p % w, y = p / w
    for (nx, ny) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)] where nx >= 0 && ny >= 0 && nx < w && ny < h {
        let q = ny * w + nx
        if !outside[q] && !isCard(q * 4) { outside[q] = true; queue.append(q) }
    }
}
for y in 0..<h {
    for x in 0..<w {
        let p = y * w + x
        // The card's own soft edge (3 px) goes with the surround
        var nearEdge = outside[p]
        if !nearEdge { for d in 1...3 {
            if (x >= d && outside[p - d]) || (x + d < w && outside[p + d]) || (y >= d && outside[p - d * w]) || (y + d < h && outside[p + d * w]) { nearEdge = true; break }
        } }
        if nearEdge { set(p * 4, brown); continue }
        // Even out the speckle in the brown, fading where a shape begins
        let c = (0..<3).map { Double(px[p * 4 + $0]) }
        let dist = sqrt(zip(c, brown).map { ($0 - $1) * ($0 - $1) }.reduce(0, +))
        let keep = max(0, min(1, (dist - 14) / 14))
        set(p * 4, zip(c, brown).map { $1 + ($0 - $1) * keep })
    }
}
let clean = full.makeImage()!

// The owl is drawn a little larger than in the picture, centred on the owl itself
func drawOwl(_ c: CGContext, in r: CGRect, crop: CGRect) {
    let k = r.width / crop.width
    c.setFillColor(CGColor(colorSpace: rgb, components: [brown[0] / 255, brown[1] / 255, brown[2] / 255, 1])!)
    c.fill(r)
    c.draw(clean, in: CGRect(x: r.minX - crop.minX * k, y: r.minY - (CGFloat(h) - crop.maxY) * k, width: CGFloat(w) * k, height: CGFloat(h) * k))
}
let regular = CGRect(x: 184, y: 210, width: 880, height: 880)   // pixels of the original, from its top left
let tight = CGRect(x: 244, y: 248, width: 804, height: 804)     // small sizes: less border

// 2. Apple's icon grid: an 824-point card in a 1024-point square, with a soft shadow
func icon(_ size: Int) -> CGImage {
    let c = context(size, size), s = CGFloat(size) / 1024
    let card = CGRect(x: 100 * s, y: 100 * s, width: 824 * s, height: 824 * s)
    let shape = CGPath(roundedRect: card, cornerWidth: 185 * s, cornerHeight: 185 * s, transform: nil)
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -10 * s), blur: 20 * s, color: CGColor(gray: 0, alpha: 0.3))
    c.addPath(shape); c.fillPath()
    c.restoreGState()
    c.addPath(shape); c.clip()
    drawOwl(c, in: card, crop: size <= 64 ? tight : regular)
    return c.makeImage()!
}

func write(_ images: [CGImage], _ type: String, to url: URL) {
    let d = CGImageDestinationCreateWithURL(url as CFURL, type as CFString, images.count, nil)!
    images.forEach { CGImageDestinationAddImage(d, $0, nil) }
    precondition(CGImageDestinationFinalize(d), "Could not write \(url.lastPathComponent)")
}

// iconutil gives every size its normal and Retina version
let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("cjw-\(UUID().uuidString).iconset")
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for pt in [16, 32, 128, 256, 512] {
    write([icon(pt)], "public.png", to: iconset.appendingPathComponent("icon_\(pt)x\(pt).png"))
    write([icon(pt * 2)], "public.png", to: iconset.appendingPathComponent("icon_\(pt)x\(pt)@2x.png"))
}
let tool = Process()
tool.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
tool.arguments = ["-c", "icns", iconset.path, "-o", resources.appendingPathComponent("AppIcon.icns").path]
try tool.run(); tool.waitUntilExit()
precondition(tool.terminationStatus == 0, "iconutil failed")
try? FileManager.default.removeItem(at: iconset)

// 3. The sidebar logo: the card alone, 96 px
let logo = context(96, 96)
let all = CGRect(x: 0, y: 0, width: 96, height: 96)
logo.addPath(CGPath(roundedRect: all, cornerWidth: 21, cornerHeight: 21, transform: nil)); logo.clip()
drawOwl(logo, in: all, crop: tight)
write([logo.makeImage()!], "public.png", to: resources.appendingPathComponent("WebUI/app-icon.png"))
print("Wrote AppIcon.icns and WebUI/app-icon.png")
