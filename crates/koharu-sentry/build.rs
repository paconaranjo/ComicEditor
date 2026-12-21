const COMMANDS: &[&str] = &["envelope", "enabled", "configured"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
