// 아이콘 그림 하나(흰 둥근 네모 위 검은 `가` 와 빨간 물결 밑줄)로 모든 아이콘을 만든다.
//   AppIcon.icns              macOS 앱 아이콘
//   menubar.png / -warn.png   메뉴 막대 흑백(템플릿) 아이콘 18pt @2x, 경고면 오른쪽 위 점
//   icon.ico                  Windows 아이콘 (16~256)
//   icon.res                  exe 에 넣는 리소스(같은 그림, 아이콘 번호 1). build.rs 가 링크한다
// 실행: sh scripts/make_icons.sh [출력 폴더]   (기본 assets/)
import AppKit

let out = URL(fileURLWithPath: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "assets")
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

let red = NSColor(srgbRed: 0.88, green: 0.16, blue: 0.16, alpha: 1)

func font(_ size: CGFloat) -> NSFont {
    NSFont(name: "AppleSDGothicNeo-Heavy", size: size) ?? NSFont.boldSystemFont(ofSize: size)
}

/// 가로 x0~x1, 높이 y 에 물결 한 줄
func wave(_ x0: CGFloat, _ x1: CGFloat, _ y: CGFloat, amp: CGFloat, waves: Int) -> NSBezierPath {
    let p = NSBezierPath()
    let step = (x1 - x0) / CGFloat(waves * 2)
    p.move(to: NSPoint(x: x0, y: y))
    for i in 0..<(waves * 2) {
        let x = x0 + step * CGFloat(i)
        let up: CGFloat = i % 2 == 0 ? amp : -amp
        p.curve(to: NSPoint(x: x + step, y: y), controlPoint1: NSPoint(x: x + step * 0.35, y: y + up), controlPoint2: NSPoint(x: x + step * 0.65, y: y + up))
    }
    return p
}

/// 글자와 밑줄. box 는 그릴 영역(정사각형)
func glyph(in box: NSRect, color: NSColor, line: NSColor) {
    let s = box.width
    let text = NSAttributedString(string: "가", attributes: [.font: font(s * 0.56), .foregroundColor: color])
    let size = text.size()
    text.draw(at: NSPoint(x: box.midX - size.width / 2, y: box.minY + s * 0.28 - font(s * 0.56).descender * 0.2))
    let w = wave(box.minX + s * 0.2, box.maxX - s * 0.2, box.minY + s * 0.2, amp: s * 0.06, waves: 3)
    w.lineWidth = s * 0.075
    w.lineCapStyle = .round
    line.setStroke()
    w.stroke()
}

/// px 크기 PNG 한 장. draw 는 0~px 좌표에 그린다
func png(_ px: Int, _ draw: (CGFloat) -> Void) -> Data {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: px, pixelsHigh: px, bitsPerSample: 8, samplesPerPixel: 4,
                               hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    rep.size = NSSize(width: px, height: px)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    draw(CGFloat(px))
    NSGraphicsContext.restoreGraphicsState()
    return rep.representation(using: .png, properties: [:])!
}

/// 앱 아이콘. inset 은 둘레 여백 비율(macOS 격자는 약 10%, Windows 는 꽉 차게)
func appIcon(_ px: Int, inset: CGFloat) -> Data {
    png(px) { s in
        let body = NSRect(x: s * inset, y: s * inset, width: s * (1 - 2 * inset), height: s * (1 - 2 * inset))
        let r = NSBezierPath(roundedRect: body, xRadius: body.width * 0.225, yRadius: body.width * 0.225)
        NSColor.white.setFill()
        r.fill()
        NSColor(white: 0.82, alpha: 1).setStroke()
        r.lineWidth = max(1, s / 256)
        r.stroke()
        glyph(in: body, color: .black, line: red)
    }
}

func write(_ data: Data, _ name: String, in dir: URL = out) throws {
    try data.write(to: dir.appendingPathComponent(name))
}

// macOS 앱 아이콘: iconset → iconutil
let set = FileManager.default.temporaryDirectory.appendingPathComponent("spell-alarm-\(getpid()).iconset")
try? FileManager.default.removeItem(at: set)
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
for pt in [16, 32, 128, 256, 512] {
    try write(appIcon(pt, inset: 0.1), "icon_\(pt)x\(pt).png", in: set)
    try write(appIcon(pt * 2, inset: 0.1), "icon_\(pt)x\(pt)@2x.png", in: set)
}
let iconutil = Process()
iconutil.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
iconutil.arguments = ["-c", "icns", set.path, "-o", out.appendingPathComponent("AppIcon.icns").path]
try iconutil.run()
iconutil.waitUntilExit()
try? FileManager.default.removeItem(at: set)
guard iconutil.terminationStatus == 0 else { fatalError("iconutil 실패") }

// 메뉴 막대: 검은 그림만(템플릿). 시스템이 라이트·다크에 맞춰 색을 바꾼다
for warn in [false, true] {
    let data = png(36) { s in
        // 경고 점 자리를 비우려고 경고면 글자를 왼쪽 아래로 조금 줄인다
        glyph(in: warn ? NSRect(x: 0, y: 1, width: 30, height: 30) : NSRect(x: 1, y: 1, width: 34, height: 34), color: .black, line: .black)
        if warn {
            NSGraphicsContext.current?.compositingOperation = .clear
            NSBezierPath(ovalIn: NSRect(x: s - 13, y: s - 13, width: 13, height: 13)).fill()
            NSGraphicsContext.current?.compositingOperation = .sourceOver
            NSColor.black.setFill()
            NSBezierPath(ovalIn: NSRect(x: s - 10, y: s - 10, width: 10, height: 10)).fill()
        }
    }
    try write(data, warn ? "menubar-warn.png" : "menubar.png")
}

// Windows: PNG 를 담은 ico 와 같은 그림의 리소스(.res)
let sizes = [16, 24, 32, 48, 256]
let images = sizes.map { appIcon($0, inset: $0 <= 32 ? 0.02 : 0.05) }
func le16(_ v: Int) -> Data { withUnsafeBytes(of: UInt16(v).littleEndian) { Data($0) } }
func le32(_ v: Int) -> Data { withUnsafeBytes(of: UInt32(v).littleEndian) { Data($0) } }
func dim(_ px: Int) -> Data { Data([UInt8(px >= 256 ? 0 : px)]) }

var ico = le16(0) + le16(1) + le16(sizes.count)
var offset = 6 + 16 * sizes.count
for (px, img) in zip(sizes, images) {
    ico += dim(px) + dim(px) + Data([0, 0]) + le16(1) + le16(32) + le32(img.count) + le32(offset)
    offset += img.count
}
images.forEach { ico += $0 }
try write(ico, "icon.ico")

/// .res 항목 하나(형식·이름은 번호)
func resource(type: Int, name: Int, flags: Int, _ data: Data) -> Data {
    var d = le32(data.count) + le32(32) + le16(0xFFFF) + le16(type) + le16(0xFFFF) + le16(name)
    d += le32(0) + le16(flags) + le16(0x0409) + le32(0) + le32(0) + data
    while d.count % 4 != 0 { d.append(0) }
    return d
}
var res = resource(type: 0, name: 0, flags: 0, Data()) // .res 파일 머리
var group = le16(0) + le16(1) + le16(sizes.count)
for (i, (px, img)) in zip(sizes, images).enumerated() {
    res += resource(type: 3, name: i + 1, flags: 0x1010, img) // RT_ICON
    group += dim(px) + dim(px) + Data([0, 0]) + le16(1) + le16(32) + le32(img.count) + le16(i + 1)
}
res += resource(type: 14, name: 1, flags: 0x1030, group) // RT_GROUP_ICON 1
try write(res, "icon.res")
