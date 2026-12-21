-- SQLite dump from Hermes cron/executions.py at 2e0157dd930767521e3f9ed1a7f61a7b59a0576d.
-- Rows were produced by create_execution, mark_execution_running and finish_execution.
BEGIN TRANSACTION;
CREATE TABLE executions (
             id TEXT PRIMARY KEY,
             job_id TEXT NOT NULL,
             source TEXT NOT NULL,
             process_id TEXT NOT NULL,
             pid INTEGER NOT NULL,
             process_started_at INTEGER,
             status TEXT NOT NULL CHECK(status IN
               ('claimed','running','completed','failed','unknown','cancelled','missed')),
             handoff_pending INTEGER NOT NULL DEFAULT 0,
             handoff_started_at REAL,
             claimed_at TEXT NOT NULL,
             started_at TEXT,
             finished_at TEXT,
             error TEXT
           , delivery_outcome TEXT, scheduled_instant TEXT, progress_at TEXT);
INSERT INTO "executions" VALUES('00000000000000000000000000000001','claimed-job','scheduler','fixture',1,NULL,'claimed',0,NULL,'2026-11-06T05:14:00.123456+01:00',NULL,NULL,NULL,NULL,NULL,NULL);
INSERT INTO "executions" VALUES('00000000000000000000000000000002','running-job','scheduler','fixture',1,NULL,'running',0,NULL,'2026-11-06T05:14:00.123456+01:00','2026-11-06T05:14:00.123456+01:00',NULL,NULL,NULL,NULL,NULL);
INSERT INTO "executions" VALUES('00000000000000000000000000000003','completed-job','scheduler','fixture',1,NULL,'completed',0,NULL,'2026-11-06T05:14:00.123456+01:00',NULL,'2026-11-06T05:14:00.123456+01:00',NULL,NULL,NULL,NULL);
INSERT INTO "executions" VALUES('00000000000000000000000000000004','expired-job','scheduler','fixture',1,NULL,'running',0,NULL,'2026-11-06T00:15:00+00:00','2026-11-06T04:14:00+00:00',NULL,NULL,NULL,NULL,NULL);
CREATE INDEX idx_executions_job_claimed ON executions(job_id, claimed_at DESC, id DESC);
CREATE INDEX idx_executions_status_claimed ON executions(status, claimed_at DESC, id DESC);
CREATE INDEX idx_executions_occurrence ON executions(job_id, scheduled_instant) WHERE status='completed';
COMMIT;
