const COMMANDS: &[&str] = &[
    "enqueue_command",
    "list_commands",
    "ack_command",
    "record_command_attempt",
    "clear_commands",
    "get_queue_status",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
