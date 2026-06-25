fn main() {
    // Tell the Rust compiler exactly where the Npcap SDK Lib folder is located
    println!("cargo:rustc-link-search=native=C:\\npcap-sdk\\Lib\\x64");

    tauri_build::build()
}