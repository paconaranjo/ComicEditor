const COMMANDS: &[&str] = &["envelope", "enabled"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
