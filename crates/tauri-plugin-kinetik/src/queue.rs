use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueRecoveryNotice {
    pub recovered_at_ms: u64,
    pub backup_path: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueStatus {
    pub persistent: bool,
    pub recovery_notice: Option<QueueRecoveryNotice>,
}

#[derive(Debug, Default)]
pub struct OfflineQueue {
    commands: Vec<QueuedCommand>,
    path: Option<PathBuf>,
}

fn corrupt_backup_path(path: &Path, recovered_at_ms: u64) -> PathBuf {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("offline_queue");
    let parent = path.parent().filter(|p| !p.as_os_str().is_empty());

    let primary_name = format!("{stem}.corrupt.{recovered_at_ms}.json");
    let primary = match parent {
        Some(dir) => dir.join(&primary_name),
        None => PathBuf::from(&primary_name),
    };
    if !primary.exists() {
        return primary;
    }

    let mut suffix = 1_u32;
    loop {
        let name = format!("{stem}.corrupt.{recovered_at_ms}.{suffix}.json");
        let candidate = match parent {
            Some(dir) => dir.join(&name),
            None => PathBuf::from(&name),
        };
        if !candidate.exists() {
            return candidate;
        }
        suffix += 1;
    }
}

impl OfflineQueue {
    pub fn in_memory() -> Self {
        Self {
            commands: Vec::new(),
            path: None,
        }
    }

    pub fn is_persistent(&self) -> bool {
        self.path.is_some()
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

    pub fn open_or_recover(path: PathBuf) -> Result<(Self, Option<QueueRecoveryNotice>), String> {
        match Self::open(path.clone()) {
            Ok(queue) => Ok((queue, None)),
            Err(reason) => {
                let recovered_at_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0);

                let backup_path = if path.exists() {
                    let backup_candidate = corrupt_backup_path(&path, recovered_at_ms);
                    fs::rename(&path, &backup_candidate).map_err(|err| {
                        format!("failed to back up corrupt offline queue file: {err}")
                    })?;
                    Some(backup_candidate.to_string_lossy().into_owned())
                } else {
                    None
                };

                let queue = Self {
                    commands: Vec::new(),
                    path: Some(path),
                };
                queue.persist()?;

                Ok((
                    queue,
                    Some(QueueRecoveryNotice {
                        recovered_at_ms,
                        backup_path,
                        reason,
                    }),
                ))
            }
        }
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

    #[test]
    fn recovers_corrupt_json_to_backup_and_remains_persistent() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kinetik_queue_recover_test_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");
        let file = dir.join("queue.json");
        let corrupt_payload = r#"[{"idempotencyKey":"k1","sessionId":"s1""#;
        fs::write(&file, corrupt_payload).expect("write corrupt file");

        let (mut queue, notice) =
            OfflineQueue::open_or_recover(file.clone()).expect("recover corrupt queue");
        let notice = notice.expect("expected recovery notice");

        assert!(queue.is_persistent());
        assert!(queue.list().is_empty());
        assert!(notice.recovered_at_ms > 0);
        assert!(!notice.reason.is_empty());

        let backup_str = notice
            .backup_path
            .as_ref()
            .expect("backup_path should be Some");
        let backup_path = PathBuf::from(backup_str);
        assert!(backup_path.exists());
        let backup_name = backup_path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("backup file name");
        assert!(
            backup_name.starts_with("queue.corrupt.") && backup_name.ends_with(".json"),
            "unexpected backup name: {backup_name}"
        );
        assert_eq!(
            fs::read_to_string(&backup_path).expect("read backup"),
            corrupt_payload
        );
        assert_eq!(
            fs::read_to_string(&file).expect("read reset file").trim(),
            "[]"
        );

        queue
            .enqueue(sample_command("k_after", "TRIP_STARTED"))
            .expect("enqueue after recovery");

        let (reloaded, second_notice) =
            OfflineQueue::open_or_recover(file).expect("reload recovered queue");
        assert!(second_notice.is_none());
        assert!(reloaded.is_persistent());
        let list = reloaded.list();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].idempotency_key, "k_after");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn open_or_recover_handles_missing_valid_and_binary_corrupt_files() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock ok")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kinetik_queue_recover_variants_{nanos}"));
        fs::create_dir_all(&dir).expect("create temp dir");

        let missing_file = dir.join("missing.json");
        let (mut missing_queue, missing_notice) =
            OfflineQueue::open_or_recover(missing_file.clone()).expect("open missing");
        assert!(missing_notice.is_none());
        assert!(missing_queue.is_persistent());
        missing_queue
            .enqueue(sample_command("k_valid", "TRIP_STARTED"))
            .expect("enqueue valid");

        let (valid_queue, valid_notice) =
            OfflineQueue::open_or_recover(missing_file).expect("open valid");
        assert!(valid_notice.is_none());
        assert_eq!(valid_queue.list().len(), 1);

        let wrong_shape_file = dir.join("wrong_shape.json");
        fs::write(&wrong_shape_file, r#"{"not":"an array"}"#).expect("write wrong shape");
        let (shape_queue, shape_notice) =
            OfflineQueue::open_or_recover(wrong_shape_file).expect("recover wrong shape");
        assert!(shape_queue.is_persistent());
        assert!(shape_notice.is_some());

        let binary_file = dir.join("binary.json");
        let raw_bytes = [0xff_u8, 0xfe, 0xfd, 0x00];
        fs::write(&binary_file, raw_bytes).expect("write binary bytes");
        let (bin_queue, bin_notice) =
            OfflineQueue::open_or_recover(binary_file).expect("recover binary bytes");
        let bin_notice = bin_notice.expect("expected notice for binary file");
        assert!(bin_queue.is_persistent());
        let backup_path = PathBuf::from(bin_notice.backup_path.expect("backup path"));
        assert_eq!(
            fs::read(&backup_path).expect("read binary backup"),
            raw_bytes
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn serializes_recovery_notice_and_status_in_camel_case() {
        let status = QueueStatus {
            persistent: true,
            recovery_notice: Some(QueueRecoveryNotice {
                recovered_at_ms: 1_766_694_000_000,
                backup_path: Some("/tmp/queue.corrupt.1766694000000.json".to_string()),
                reason: "failed to parse offline queue file: EOF".to_string(),
            }),
        };

        let json = serde_json::to_value(&status).expect("serialize status");
        assert_eq!(json["persistent"], serde_json::json!(true));
        assert_eq!(
            json["recoveryNotice"]["recoveredAtMs"],
            serde_json::json!(1_766_694_000_000_u64)
        );
        assert_eq!(
            json["recoveryNotice"]["backupPath"],
            serde_json::json!("/tmp/queue.corrupt.1766694000000.json")
        );
        assert_eq!(
            json["recoveryNotice"]["reason"],
            serde_json::json!("failed to parse offline queue file: EOF")
        );

        let roundtrip: QueueStatus = serde_json::from_value(json).expect("deserialize status");
        assert_eq!(roundtrip, status);
    }
}
