import AppKit
import ImageIO

enum IconGenerator {
    static func drawIconArtwork(in ctx: CGContext, canvasSize: CGFloat) {
        ctx.setAllowsAntialiasing(true)
        ctx.setShouldAntialias(true)

        let pad = canvasSize * 0.08
        let rect = CGRect(x: pad, y: pad, width: canvasSize - pad * 2, height: canvasSize - pad * 2)
        let corner = canvasSize * 0.20

        // Deep indigo outer card (#233B5D)
        let outerPath = CGPath(roundedRect: rect, cornerWidth: corner, cornerHeight: corner, transform: nil)
        ctx.saveGState()
        ctx.setShadow(
            offset: CGSize(width: 0, height: -canvasSize * 0.02),
            blur: canvasSize * 0.05,
            color: NSColor(calibratedWhite: 0, alpha: 0.28).cgColor
        )
        ctx.setFillColor(NSColor(calibratedRed: 0.137, green: 0.231, blue: 0.365, alpha: 1.0).cgColor)
        ctx.addPath(outerPath)
        ctx.fillPath()
        ctx.restoreGState()

        // Inner warm washi page (#FBF8F1)
        let inset = canvasSize * 0.055
        let pageRect = rect.insetBy(dx: inset, dy: inset)
        let pageCorner = canvasSize * 0.145
        let pagePath = CGPath(roundedRect: pageRect, cornerWidth: pageCorner, cornerHeight: pageCorner, transform: nil)
        ctx.setFillColor(NSColor(calibratedRed: 0.984, green: 0.973, blue: 0.945, alpha: 1.0).cgColor)
        ctx.addPath(pagePath)
        ctx.fillPath()

        // Subtle vertical tategaki ruling lines
        ctx.saveGState()
        ctx.addPath(pagePath)
        ctx.clip()
        ctx.setStrokeColor(NSColor(calibratedRed: 0.84, green: 0.80, blue: 0.73, alpha: 0.65).cgColor)
        ctx.setLineWidth(max(1.0, canvasSize * 0.004))
        let cols = 5
        for i in 1..<cols {
            let x = pageRect.minX + (pageRect.width * CGFloat(i) / CGFloat(cols))
            ctx.move(to: CGPoint(x: x, y: pageRect.minY + canvasSize * 0.05))
            ctx.addLine(to: CGPoint(x: x, y: pageRect.maxY - canvasSize * 0.05))
        }
        ctx.strokePath()
        ctx.restoreGState()

        // Main Mincho glyph "文" in deep sumi ink (#1D1C19)
        let fontSize = canvasSize * 0.44
        let font = NSFont(name: "Hiragino Mincho ProN W6", size: fontSize)
            ?? NSFont(name: "Hiragino Mincho ProN", size: fontSize)
            ?? NSFont.systemFont(ofSize: fontSize, weight: .bold)

        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center

        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: NSColor(calibratedRed: 0.114, green: 0.110, blue: 0.098, alpha: 1.0),
            .paragraphStyle: paragraph
        ]
        let glyph = NSAttributedString(string: "文", attributes: attrs)
        let glyphSize = glyph.size()
        let glyphRect = CGRect(
            x: pageRect.midX - glyphSize.width / 2,
            y: pageRect.midY - glyphSize.height / 2 + canvasSize * 0.015,
            width: glyphSize.width,
            height: glyphSize.height
        )
        glyph.draw(in: glyphRect)

        // Vermilion hanko seal in bottom-left (#9E3B2B)
        let sealSize = canvasSize * 0.135
        let sealRect = CGRect(
            x: pageRect.minX + canvasSize * 0.055,
            y: pageRect.minY + canvasSize * 0.055,
            width: sealSize,
            height: sealSize
        )
        let sealPath = CGPath(roundedRect: sealRect, cornerWidth: canvasSize * 0.025, cornerHeight: canvasSize * 0.025, transform: nil)
        ctx.setFillColor(NSColor(calibratedRed: 0.62, green: 0.23, blue: 0.17, alpha: 0.94).cgColor)
        ctx.addPath(sealPath)
        ctx.fillPath()

        let sealFont = NSFont(name: "Hiragino Mincho ProN W6", size: sealSize * 0.62)
            ?? NSFont.systemFont(ofSize: sealSize * 0.62, weight: .bold)
        let sealAttrs: [NSAttributedString.Key: Any] = [
            .font: sealFont,
            .foregroundColor: NSColor(calibratedRed: 0.99, green: 0.97, blue: 0.94, alpha: 1.0),
            .paragraphStyle: paragraph
        ]
        let sealGlyph = NSAttributedString(string: "古", attributes: sealAttrs)
        let sgSize = sealGlyph.size()
        sealGlyph.draw(in: CGRect(
            x: sealRect.midX - sgSize.width / 2,
            y: sealRect.midY - sgSize.height / 2,
            width: sgSize.width,
            height: sgSize.height
        ))
    }

    static func renderBitmap(pixelSize px: Int) -> NSBitmapImageRep? {
        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: px,
            pixelsHigh: px,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return nil }
        rep.size = NSSize(width: px, height: px)

        NSGraphicsContext.saveGraphicsState()
        if let gCtx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = gCtx
            drawIconArtwork(in: gCtx.cgContext, canvasSize: CGFloat(px))
            gCtx.flushGraphics()
        }
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }

    static func makeAppIcon(size: CGFloat = 512) -> NSImage {
        let px = Int(size)
        let img = NSImage(size: NSSize(width: size, height: size))
        if let rep = renderBitmap(pixelSize: px) {
            img.addRepresentation(rep)
        }
        return img
    }

    static func exportIcnsFile(to icnsURL: URL) throws {
        _ = NSApplication.shared
        let sizes = [16, 32, 64, 128, 256, 512, 1024]
        guard let dest = CGImageDestinationCreateWithURL(
            icnsURL as CFURL,
            "com.apple.icns" as CFString,
            sizes.count,
            nil
        ) else {
            throw NSError(domain: "IconGenerator", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to create ICNS destination"])
        }

        for px in sizes {
            if let rep = renderBitmap(pixelSize: px), let cgImg = rep.cgImage {
                CGImageDestinationAddImage(dest, cgImg, nil)
            }
        }

        guard CGImageDestinationFinalize(dest) else {
            throw NSError(domain: "IconGenerator", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to finalize ICNS file"])
        }
    }
}
