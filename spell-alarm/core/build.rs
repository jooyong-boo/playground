//! Kiwi C API(Apache-2.0) 를 직접 연결한다. 위치는 KIWI_LIB_DIR 로 바꿀 수 있다.
fn main() {
    let dir = std::env::var("KIWI_LIB_DIR").unwrap_or_else(|_| {
        let root = std::env::var("CARGO_MANIFEST_DIR").unwrap();
        let os = if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") { "win_x64" } else { "mac_arm64" };
        format!("{root}/../vendor/kiwi/{os}/lib")
    });
    println!("cargo:rerun-if-env-changed=KIWI_LIB_DIR");
    println!("cargo:rustc-link-search=native={dir}");
    println!("cargo:rustc-link-lib=dylib=kiwi");
    // build script 의 cfg! 는 빌드하는 기계 기준이라 대상 OS 는 환경 변수로 본다
    // 아이콘(scripts/make_icons.sh 가 만든 리소스)을 exe 에 넣는다. lld-link 는 .res 를 그대로 받는다
    let icons = format!("{}/../assets", std::env::var("CARGO_MANIFEST_DIR").unwrap());
    println!("cargo:rerun-if-changed={icons}");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rustc-link-arg-bins={icons}/icon.res");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,{dir}");
        println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path");
    }
}
