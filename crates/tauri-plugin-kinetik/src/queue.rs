use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QueuedCommandKind {
    Transition,
    Telemetry,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedCommand {
    pub idempotency_key: String,
    pub session_id: String,
    pub kind: QueuedCommandKind,
    #[serde(default)]
    pub event: Option<String>,
    #[serde(default)]
    pub payload: serde_json::Value,
    pub created_at: String,
    #[serde(default)]
    pub attempts: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Default)]
pub struct OfflineQueue {
    commands: Vec<QueuedCommand>,
    path: Option<PathBuf>,
}

impl OfflineQueue {
    pub fn in_memory() -> Self {
        Self {
            commands: Vec::new(),
            path: None,
        }
    }

    pub fn open(path: PathBuf) -> Result<Self, String> {
        let commands = if path.exists() {
            let content = fs::read_to_string(&path)
                .map_err(|err| format!("failed to read offline queue file: {err}"))?;
            if content.trim().is_empty() {
                Vec::new()
            } else {
                serde_json::from_str::<Vec<QueuedCommand>>(&content)
                    .map_err(|err| format!("failed to parse offline queue file: {err}"))?
            }
        } else {
            Vec::new()
        };

        Ok(Self {
            commands,
            path: Some(path),
        })
    }

    fn persist(&self) -> Result<(), String> {
        let Some(ref path) = self.path else {
            return Ok(());
        };

        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|err| format!("failed to create queue directory: {err}"))?;
            }
        }

        let tmp_path = path.with_extension("json.tmp");
        let json = serde_json::to_string_pretty(&self.commands)
            .map_err(|err| format!("failed to serialize offline queue: {err}"))?;

        fs::write(&tmp_path, json)
            .map_err(|err| format!("failed to write temporary queue file: {err}"))?;
        fs::rename(&tmp_path, path)
            .map_err(|err| format!("failed to atomically replace queue file: {err}"))?;

        Ok(())
    }

    pub fn enqueue(&mut self, command: QueuedCommand) -> Result<QueuedCommand, String> {
        if let Some(existing) = self
            .commands
            .iter()
            .find(|entry| entry.idempotency_key == command.idempotency_key)
        {
            return Ok(existing.clone());
        }

        self.commands.push(command.clone());
        self.persist()?;
        Ok(command)
    }

    pub fn list(&self) -> Vec<QueuedCommand> {
        self.commands.clone()
    }

    pub fn ack(&mut self, idempotency_key: &str) -> Result<bool, String> {
        let before = self.commands.len();
        self.commands
            .retain(|entry| entry.idempotency_key != idempotency_key);
        let removed = self.commands.len() != before;
        if removed {
            self.persist()?;
        }
        Ok(removed)
    }

    pub fn increment_attempt(&mut self, idempotency_key: &str) -> Result<Option<u32>, String> {
        let Some(entry) = self
            .commands
            .iter_mut()
            .find(|item| item.idempotency_key == idempotency_key)
        else {
            return Ok(None);
        };

        entry.attempts += 1;
        let attempts = entry.attempts;
        self.persist()?;
        Ok(Some(attempts))
    }

    pub fn record_attempt(
        &mut self,
        idempotency_key: &str,
        last_error: Option<String>,
    ) -> Result<Option<QueuedCommand>, String> {
        let Some(entry) = self
            .commands
            .iter_mut()
            .find(|item| item.idempotency_key == idempotency_key)
        else {
            return Ok(None);
        };

        entry.attempts += 1;
        entry.last_error = last_error;
        let updated = entry.clone();
        self.persist()?;
        Ok(Some(updated))
    }

    pub fn clear(&mut self) -> Result<usize, String> {
        let count = self.commands.len();
        if count > 0 {
            self.commands.clear();
            self.persist()?;
        }
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn sample_command(key: &str, event: &str) -> QueuedCommand {
        QueuedCommand {
            idempotency_key: key.to_string(),
            session_id: "sess_1".to_string(),
            kind: QueuedCommandKind::Transition,
            event: Some(event.to_string()),
            payload: serde_json::json!({ "actualDistanceMiles": 4.5 }),
            created_at: "2026-12-22T08:00:00Z".to_string(),
            attempts: 0,
            last_error: None,
        }
    }

    #[test]
    fn maintains_fifo_order_and_deduplicates_by_idempotency_key() {
        let mut queue = OfflineQueue::in_memory();
        let c1 = sample_command("idem_1", "TRIP_STARTED");
        let c2 = sample_command("idem_2", "TRIP_COMPLETED");
        let dup = sample_command("idem_1", "DUPLICATE_EVENT");

        queue.enqueue(c1).expect("enqueue c1");
        queue.enqueue(c2).expect("enqueue c2");
        let returned_dup = queue.enqueue(dup).expect("enqueue dup");

        assert_eq!(returned_dup.event.as_deref(), Some("TRIP_STARTED"));
        let list = queue.list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].idempotency_key, "idem_1");
        assert_eq!(list[1].idempotency_key, "idem_2");

        assert_eq!(queue.increment_attempt("idem_1").unwrap(), Some(1));
        assert!(queue.ack("idem_1").unwrap());
        assert!(!queue.ack("idem_missing").unwrap());
        assert_eq!(queue.list().len(), 1);
        assert_eq!(queue.clear().unwrap(), 1);
        assert!(queue.list().is_empty());
    }

    #[test]
    fn persists_atomically_across_reloads() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kinetik_queue_test_{nanos}"));
        let file = dir.join("queue.json");

        {
            let mut queue = OfflineQueue::open(file.clone()).expect("open new queue");
            queue
                .enqueue(sample_command("idem_disk_1", "TRIP_STARTED"))
                .expect("enqueue");
            queue
                .enqueue(QueuedCommand {
                    idempotency_key: "idem_disk_2".to_string(),
                    session_id: "sess_1".to_string(),
                    kind: QueuedCommandKind::Telemetry,
                    event: None,
                    payload: serde_json::json!({ "coordinates": { "lat": 37.77, "lng": -122.42 } }),
                    created_at: "2026-12-22T08:05:00Z".to_string(),
                    attempts: 0,
                    last_error: None,
                })
                .expect("enqueue telemetry");
        }

        let reloaded = OfflineQueue::open(file.clone()).expect("reload queue");
        let list = reloaded.list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].kind, QueuedCommandKind::Transition);
        assert_eq!(list[1].kind, QueuedCommandKind::Telemetry);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn records_attempts_and_persists_last_error_across_reloads() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kinetik_queue_attempt_test_{nanos}"));
        let file = dir.join("queue.json");

        {
            let mut queue = OfflineQueue::open(file.clone()).expect("open new queue");
            queue
                .enqueue(sample_command("k1", "TRIP_STARTED"))
                .expect("enqueue k1");

            let updated = queue
                .record_attempt("k1", Some("network timeout".to_string()))
                .expect("record attempt 1")
                .expect("k1 exists");
            assert_eq!(updated.attempts, 1);
            assert_eq!(updated.last_error.as_deref(), Some("network timeout"));

            let missing = queue
                .record_attempt("k_missing", Some("ignored".to_string()))
                .expect("record missing");
            assert!(missing.is_none());
        }

        let mut reloaded = OfflineQueue::open(file.clone()).expect("reload queue");
        let list = reloaded.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].idempotency_key, "k1");
        assert_eq!(list[0].attempts, 1);
        assert_eq!(list[0].last_error.as_deref(), Some("network timeout"));

        let second = reloaded
            .record_attempt("k1", Some("503 service unavailable".to_string()))
            .expect("record attempt 2")
            .expect("k1 exists");
        assert_eq!(second.attempts, 2);
        assert_eq!(
            second.last_error.as_deref(),
            Some("503 service unavailable")
        );

        let reloaded_again = OfflineQueue::open(file).expect("reload queue again");
        let final_list = reloaded_again.list();
        assert_eq!(final_list[0].attempts, 2);
        assert_eq!(
            final_list[0].last_error.as_deref(),
            Some("503 service unavailable")
        );

        let _ = fs::remove_dir_all(&dir);
    }
}
