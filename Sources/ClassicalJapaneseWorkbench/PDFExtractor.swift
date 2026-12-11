import AppKit
import Foundation
import ImageIO
import PDFKit
import UniformTypeIdentifiers

/// Extracts embedded text and renders crisp page images from local PDFs using native macOS `PDFKit`
/// so scanned vertical Classical Japanese editions (*kanbun*, *wabun*, *kuzushiji*, print *furigana*)
/// can be transcribed accurately by Vision-capable AI models.
enum PDFExtractor {
    struct PagePayload {
        let pageNumber: Int // 1-indexed
        let embeddedText: String
        let pngBase64: String
        let widthPx: Int
        let heightPx: Int
    }

    enum PDFError: Error, LocalizedError {
        case cannotOpenPDF(String)
        case invalidPageRange(String)
        case renderFailed(Int)

        var errorDescription: String? {
            switch self {
            case .cannotOpenPDF(let name): return "Could not open PDF file: \(name)"
            case .invalidPageRange(let msg): return msg
            case .renderFailed(let pageNum): return "Could not render PDF page \(pageNum) into an image."
            }
        }
    }

    static func inspectPDF(at url: URL) throws -> [String: Any] {
        guard let doc = PDFDocument(url: url) else {
            throw PDFError.cannotOpenPDF(url.lastPathComponent)
        }
        let attrs = doc.documentAttributes ?? [:]
        let rawTitle = (attrs[PDFDocumentAttribute.titleAttribute] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let rawAuthor = (attrs[PDFDocumentAttribute.authorAttribute] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return [
            "path": url.path,
            "filename": url.lastPathComponent,
            "pageCount": doc.pageCount,
            "title": rawTitle.isEmpty ? url.deletingPathExtension().lastPathComponent : rawTitle,
            "author": rawAuthor
        ]
    }

    static func extractPages(
        at url: URL,
        startPage: Int,
        endPage: Int,
        renderImages: Bool = true,
        maxDimensionPx: CGFloat = 1750
    ) throws -> [PagePayload] {
        guard let doc = PDFDocument(url: url) else {
            throw PDFError.cannotOpenPDF(url.lastPathComponent)
        }
        let total = doc.pageCount
        guard total > 0 else {
            throw PDFError.invalidPageRange("This PDF has 0 pages.")
        }

        let lo = max(1, min(total, startPage))
        let hi = max(lo, min(total, endPage))

        var pages: [PagePayload] = []
        for pageNum in lo...hi {
            guard let page = doc.page(at: pageNum - 1) else { continue }
            let text = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

            var base64 = ""
            var wPx = 0
            var hPx = 0
            if renderImages {
                guard let rendered = renderPageToJPEG(page: page, maxDimensionPx: maxDimensionPx),
                      !rendered.data.isEmpty else {
                    throw PDFError.renderFailed(pageNum)
                }
                base64 = rendered.data.base64EncodedString()
                wPx = rendered.width
                hPx = rendered.height
            }

            pages.append(PagePayload(
                pageNumber: pageNum,
                embeddedText: text,
                pngBase64: base64,
                widthPx: wPx,
                heightPx: hPx
            ))
        }
        return pages
    }

    /// Pure CoreGraphics page renderer (100% thread-safe on background queues, unlike AppKit NSImage.tiffRepresentation).
    private static func renderPageToJPEG(page: PDFPage, maxDimensionPx: CGFloat) -> (data: Data, width: Int, height: Int)? {
        let crop = page.bounds(for: .cropBox)
        let box: PDFDisplayBox = (crop.width > 1 && crop.height > 1) ? .cropBox : .mediaBox
        let rawBounds = page.bounds(for: box)
        guard rawBounds.width > 1 && rawBounds.height > 1 else { return nil }

        // Respect page rotation (/Rotate 90 or 270 swaps displayed width & height)
        let rot = ((page.rotation % 360) + 360) % 360
        let displayW = (rot == 90 || rot == 270) ? rawBounds.height : rawBounds.width
        let displayH = (rot == 90 || rot == 270) ? rawBounds.width : rawBounds.height

        let baseScale: CGFloat = 2.0
        let naturalMax = max(displayW * baseScale, displayH * baseScale)
        let scale = naturalMax > maxDimensionPx ? (maxDimensionPx / max(displayW, displayH)) : baseScale

        let pxW = max(1, Int((displayW * scale).rounded()))
        let pxH = max(1, Int((displayH * scale).rounded()))

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        guard let ctx = CGContext(
            data: nil,
            width: pxW,
            height: pxH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else { return nil }

        ctx.setFillColor(CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0))
        ctx.fill(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        ctx.interpolationQuality = .high
        ctx.scaleBy(x: scale, y: scale)
        // Draw through Core Graphics: getDrawingTransform maps the crop/media box (with its origin offset)
        // and the page's own /Rotate into the upright output rect exactly once. (PDFPage.draw(with:to:)
        // already applies the page transform itself, so concatenating transform(for:) first rotated
        // /Rotate 90/270 pages twice — upside down, shifted, half blank.)
        guard let cgPage = page.pageRef else { return nil }
        let cgBox: CGPDFBox = (box == .cropBox) ? .cropBox : .mediaBox
        let target = CGRect(x: 0, y: 0, width: displayW, height: displayH)
        ctx.concatenate(cgPage.getDrawingTransform(cgBox, rect: target, rotate: 0, preserveAspectRatio: true))
        ctx.clip(to: cgPage.getBoxRect(cgBox))
        ctx.drawPDFPage(cgPage)

        guard let cgImage = ctx.makeImage() else { return nil }
        let jpegData = NSMutableData()
        if let dest = CGImageDestinationCreateWithData(jpegData, UTType.jpeg.identifier as CFString, 1, nil) {
            let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.82]
            CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
            if CGImageDestinationFinalize(dest), jpegData.length > 0 {
                return (jpegData as Data, pxW, pxH)
            }
        }
        let pngData = NSMutableData()
        if let dest = CGImageDestinationCreateWithData(pngData, UTType.png.identifier as CFString, 1, nil) {
            CGImageDestinationAddImage(dest, cgImage, nil)
            if CGImageDestinationFinalize(dest), pngData.length > 0 {
                return (pngData as Data, pxW, pxH)
            }
        }
        return nil
    }
}
