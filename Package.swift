// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ClassicalJapaneseWorkbench",
    platforms: [
        .macOS(.v13)
    ],
    products: [
        .executable(
            name: "ClassicalJapaneseWorkbench",
            targets: ["ClassicalJapaneseWorkbench"]
        )
    ],
    targets: [
        .executableTarget(
            name: "ClassicalJapaneseWorkbench",
            path: "Sources/ClassicalJapaneseWorkbench",
            linkerSettings: [
                .linkedLibrary("z"),
                .linkedFramework("PDFKit"),
                .linkedFramework("Security")
            ]
        )
    ]
)
