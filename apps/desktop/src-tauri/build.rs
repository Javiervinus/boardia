fn main() {
    println!("cargo:rerun-if-env-changed=TASKBOARD_DEFAULT_URL");
    println!("cargo:rerun-if-env-changed=TASKBOARD_OLDER_PASSWORD");
    tauri_build::build()
}
