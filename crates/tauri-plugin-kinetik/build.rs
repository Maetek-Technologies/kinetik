const COMMANDS: &[&str] = &[
    "enqueue_command",
    "list_commands",
    "ack_command",
    "record_command_attempt",
    "clear_commands",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
