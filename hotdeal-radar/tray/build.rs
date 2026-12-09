fn main() {
    println!("cargo:rerun-if-env-changed=HOTDEAL_DIR");
    println!("cargo:rerun-if-env-changed=HOTDEAL_NODE");
    tauri_build::build()
}
