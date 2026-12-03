import type Database from 'better-sqlite3'

export const migrations = [{
  version: 1,
  sql: `
    CREATE TABLE meetings (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, startedAt INTEGER NOT NULL, endedAt INTEGER,
      duration INTEGER NOT NULL DEFAULT 0, recordingStatus TEXT NOT NULL,
      notesStatus TEXT NOT NULL DEFAULT 'pending', microphoneAudioPath TEXT, systemAudioPath TEXT,
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, error TEXT, notesMessage TEXT
    );
    CREATE TABLE transcript_segments (
      id TEXT NOT NULL, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('mic','system')), speakerId TEXT NOT NULL,
      text TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL,
      isFinal INTEGER NOT NULL CHECK(isFinal = 1), PRIMARY KEY(meetingId,id),
      CHECK(startMs >= 0 AND endMs >= startMs)
    );
    CREATE INDEX transcript_timeline ON transcript_segments(meetingId,startMs,endMs,id);
    CREATE TABLE meeting_notes (
      meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      summary TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL, generatedAt INTEGER NOT NULL
    );
    CREATE TABLE decisions (
      id TEXT PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      text TEXT NOT NULL, atMs INTEGER NOT NULL CHECK(atMs >= 0)
    );
    CREATE INDEX decisions_meeting ON decisions(meetingId,atMs);
    CREATE TABLE action_items (
      id TEXT PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      task TEXT NOT NULL, owner TEXT, due TEXT, status TEXT NOT NULL CHECK(status IN ('pending','done'))
    );
    CREATE INDEX actions_meeting_status ON action_items(meetingId,status);
    CREATE TABLE speakers (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('mic','system')), displayName TEXT NOT NULL,
      PRIMARY KEY(meetingId,source)
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `
}, {
  version: 2,
  sql: `
    CREATE VIRTUAL TABLE transcript_fts USING fts5(text,meetingId UNINDEXED,source UNINDEXED,
      startMs UNINDEXED,endMs UNINDEXED,content='transcript_segments',content_rowid='rowid',
      tokenize='unicode61 remove_diacritics 2',prefix='2 3 4');
    CREATE TRIGGER transcript_fts_insert AFTER INSERT ON transcript_segments BEGIN
      INSERT INTO transcript_fts(rowid,text,meetingId,source,startMs,endMs)
        VALUES(new.rowid,new.text,new.meetingId,new.source,new.startMs,new.endMs);
    END;
    CREATE TRIGGER transcript_fts_delete AFTER DELETE ON transcript_segments BEGIN
      INSERT INTO transcript_fts(transcript_fts,rowid,text,meetingId,source,startMs,endMs)
        VALUES('delete',old.rowid,old.text,old.meetingId,old.source,old.startMs,old.endMs);
    END;
    CREATE TRIGGER transcript_fts_update AFTER UPDATE ON transcript_segments BEGIN
      INSERT INTO transcript_fts(transcript_fts,rowid,text,meetingId,source,startMs,endMs)
        VALUES('delete',old.rowid,old.text,old.meetingId,old.source,old.startMs,old.endMs);
      INSERT INTO transcript_fts(rowid,text,meetingId,source,startMs,endMs)
        VALUES(new.rowid,new.text,new.meetingId,new.source,new.startMs,new.endMs);
    END;
    INSERT INTO transcript_fts(transcript_fts) VALUES('rebuild');
  `
}, {
  version: 3,
  sql: `
    CREATE VIRTUAL TABLE notes_fts USING fts5(text,meetingId UNINDEXED,category UNINDEXED,targetId UNINDEXED,atMs UNINDEXED,
      tokenize='unicode61 remove_diacritics 2',prefix='2 3 4');
    INSERT INTO notes_fts SELECT summary,meetingId,'Summary',meetingId,NULL FROM meeting_notes;
    INSERT INTO notes_fts SELECT text,meetingId,'Decision',id,atMs FROM decisions;
    INSERT INTO notes_fts SELECT task || ' ' || COALESCE(owner,'') || ' ' || COALESCE(due,''),meetingId,'Action item',id,NULL FROM action_items;
    CREATE TRIGGER notes_search_insert AFTER INSERT ON meeting_notes BEGIN
      INSERT INTO notes_fts VALUES(new.summary,new.meetingId,'Summary',new.meetingId,NULL); END;
    CREATE TRIGGER notes_search_update AFTER UPDATE ON meeting_notes BEGIN
      DELETE FROM notes_fts WHERE meetingId=old.meetingId AND category='Summary';
      INSERT INTO notes_fts VALUES(new.summary,new.meetingId,'Summary',new.meetingId,NULL); END;
    CREATE TRIGGER notes_search_delete AFTER DELETE ON meeting_notes BEGIN
      DELETE FROM notes_fts WHERE meetingId=old.meetingId AND category='Summary'; END;
    CREATE TRIGGER decisions_search_insert AFTER INSERT ON decisions BEGIN
      INSERT INTO notes_fts VALUES(new.text,new.meetingId,'Decision',new.id,new.atMs); END;
    CREATE TRIGGER decisions_search_delete AFTER DELETE ON decisions BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Decision'; END;
    CREATE TRIGGER decisions_search_update AFTER UPDATE ON decisions BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Decision';
      INSERT INTO notes_fts VALUES(new.text,new.meetingId,'Decision',new.id,new.atMs); END;
    CREATE TRIGGER actions_search_insert AFTER INSERT ON action_items BEGIN
      INSERT INTO notes_fts VALUES(new.task || ' ' || COALESCE(new.owner,'') || ' ' || COALESCE(new.due,''),new.meetingId,'Action item',new.id,NULL); END;
    CREATE TRIGGER actions_search_delete AFTER DELETE ON action_items BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Action item'; END;
    CREATE TRIGGER actions_search_update AFTER UPDATE ON action_items BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Action item';
      INSERT INTO notes_fts VALUES(new.task || ' ' || COALESCE(new.owner,'') || ' ' || COALESCE(new.due,''),new.meetingId,'Action item',new.id,NULL); END;
    CREATE TABLE deletion_jobs(meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE, phase TEXT NOT NULL, error TEXT);
    CREATE TABLE notes_queue(meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE, attempts INTEGER NOT NULL DEFAULT 0, nextAt INTEGER NOT NULL DEFAULT 0);
  `
}, {
  version: 4,
  sql: `
    CREATE TABLE note_sources (
      meetingId TEXT NOT NULL, targetId TEXT NOT NULL, segmentId TEXT NOT NULL,
      PRIMARY KEY(meetingId,targetId),
      FOREIGN KEY(meetingId,segmentId) REFERENCES transcript_segments(meetingId,id) ON DELETE CASCADE
    );
    INSERT INTO note_sources
      SELECT d.meetingId,d.id,MIN(t.id) FROM decisions d JOIN transcript_segments t
        ON t.meetingId=d.meetingId AND d.atMs BETWEEN t.startMs AND t.endMs
      GROUP BY d.meetingId,d.id HAVING COUNT(*)=1;
    UPDATE meetings SET notesStatus='pending',notesMessage='Waiting for the notes provider.'
      WHERE notesStatus='failed' AND notesMessage='Automatic retries exhausted. Start the provider, then choose Retry pending notes in Settings.'
        AND id IN (SELECT meetingId FROM notes_queue);
  `
}, {
  version: 5,
  sql: `
    CREATE TABLE bookmarks(id TEXT PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      atMs INTEGER NOT NULL CHECK(atMs>=0), note TEXT NOT NULL);
    CREATE INDEX bookmarks_timeline ON bookmarks(meetingId,atMs);
    CREATE TABLE crm_deliveries(meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      recordId TEXT NOT NULL, endpoint TEXT NOT NULL, status TEXT NOT NULL, sentAt INTEGER,
      PRIMARY KEY(meetingId,recordId,endpoint));
    CREATE TABLE remote_speakers(meetingId TEXT NOT NULL, segmentId TEXT NOT NULL, label TEXT NOT NULL,
      PRIMARY KEY(meetingId,segmentId),
      FOREIGN KEY(meetingId,segmentId) REFERENCES transcript_segments(meetingId,id) ON DELETE CASCADE);
  `
}, {
  version: 6,
  sql: `
    ALTER TABLE meetings ADD COLUMN reviewedAt INTEGER;
    ALTER TABLE meetings ADD COLUMN titleOrigin TEXT NOT NULL DEFAULT 'generated';
    CREATE TABLE notes_sections (
      id TEXT PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('generated','edited'))
    );
    CREATE INDEX notes_sections_meeting ON notes_sections(meetingId,position);
    CREATE TABLE insight_meta (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, section TEXT NOT NULL,
      origin TEXT NOT NULL CHECK(origin IN ('generated','edited')), language TEXT NOT NULL,
      PRIMARY KEY(meetingId,section)
    );
    CREATE TABLE note_evidence (
      meetingId TEXT NOT NULL, targetId TEXT NOT NULL, segmentId TEXT NOT NULL,
      PRIMARY KEY(meetingId,targetId,segmentId),
      FOREIGN KEY(meetingId,segmentId) REFERENCES transcript_segments(meetingId,id) ON DELETE CASCADE
    );
    INSERT INTO note_evidence SELECT meetingId,targetId,segmentId FROM note_sources;
    CREATE TABLE notes_versions (
      id INTEGER PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      snapshot TEXT NOT NULL, createdAt INTEGER NOT NULL
    );
    CREATE TRIGGER sections_search_insert AFTER INSERT ON notes_sections BEGIN
      INSERT INTO notes_fts VALUES(new.title || ' ' || COALESCE((SELECT group_concat(json_extract(value,'$.text'),' ') FROM json_each(new.body)),''),new.meetingId,'Notes',new.id,NULL); END;
    CREATE TRIGGER sections_search_delete AFTER DELETE ON notes_sections BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Notes'; END;
    CREATE TRIGGER sections_search_update AFTER UPDATE ON notes_sections BEGIN
      DELETE FROM notes_fts WHERE targetId=old.id AND category='Notes';
      INSERT INTO notes_fts VALUES(new.title || ' ' || COALESCE((SELECT group_concat(json_extract(value,'$.text'),' ') FROM json_each(new.body)),''),new.meetingId,'Notes',new.id,NULL); END;
    INSERT INTO notes_fts SELECT title,id,'Title',id || ':title',NULL FROM meetings;
    CREATE TRIGGER titles_search_insert AFTER INSERT ON meetings BEGIN
      INSERT INTO notes_fts VALUES(new.title,new.id,'Title',new.id || ':title',NULL); END;
    CREATE TRIGGER titles_search_update AFTER UPDATE OF title ON meetings BEGIN
      DELETE FROM notes_fts WHERE meetingId=old.id AND category='Title';
      INSERT INTO notes_fts VALUES(new.title,new.id,'Title',new.id || ':title',NULL); END;
    CREATE TRIGGER titles_search_delete AFTER DELETE ON meetings BEGIN
      DELETE FROM notes_fts WHERE meetingId=old.id AND category='Title'; END;
  `
}, {
  version: 7,
  sql: `
    CREATE TABLE diarization_sessions (
      meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      microphoneMode TEXT NOT NULL, message TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE voice_speakers (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      id TEXT NOT NULL, displayName TEXT NOT NULL, source TEXT NOT NULL,
      status TEXT NOT NULL, centroid TEXT NOT NULL, observations INTEGER NOT NULL,
      mergedInto TEXT, PRIMARY KEY(meetingId,id)
    );
    CREATE TABLE speaker_turns (
      id INTEGER PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      source TEXT NOT NULL, startMs INTEGER NOT NULL, endMs INTEGER NOT NULL,
      speakerId TEXT NOT NULL, confidence REAL NOT NULL, status TEXT NOT NULL
    );
    CREATE INDEX speaker_turn_timeline ON speaker_turns(meetingId,source,startMs,endMs);
    CREATE TABLE speaker_assignments (
      meetingId TEXT NOT NULL, segmentId TEXT NOT NULL, speakerId TEXT NOT NULL,
      confidence REAL NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY(meetingId,segmentId),
      FOREIGN KEY(meetingId,segmentId) REFERENCES transcript_segments(meetingId,id) ON DELETE CASCADE
    );
    CREATE TABLE speaker_edits (
      id INTEGER PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      snapshot TEXT NOT NULL
    );
    CREATE VIEW diarization_labels AS SELECT a.meetingId,a.segmentId,
      CASE WHEN a.speakerId='unknown' THEN 'Unknown'
           WHEN a.speakerId='you' THEN COALESCE(c.displayName,'You')
           ELSE COALESCE(s.displayName,'Unknown') END AS label
      FROM speaker_assignments a
      LEFT JOIN voice_speakers s ON s.meetingId=a.meetingId AND s.id=a.speakerId
      LEFT JOIN speakers c ON c.meetingId=a.meetingId AND c.source='mic';
  `
}, {
  version: 8,
  sql: `
    CREATE TABLE IF NOT EXISTS meeting_refinements (
      meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending','running','completed','failed','skipped')),
      config TEXT NOT NULL, message TEXT NOT NULL, originalTranscript TEXT, result TEXT
    );
  `
}, {
  version: 9,
  sql: `
    CREATE TABLE refinement_chunks (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK(source IN ('mic','system')),
      key TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(meetingId, source, key)
    );
    CREATE TABLE postprocess_chunks (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      stage TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(meetingId, stage, key)
    );
    CREATE TABLE postprocess_stages (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      stage TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(meetingId, stage)
    );
  `
}, {
  version: 10,
  sql: `
    CREATE TABLE meeting_participants (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      speakerId TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('mic','system')),
      displayName TEXT, PRIMARY KEY(meetingId,speakerId)
    );
    CREATE TABLE action_owners (
      actionId TEXT PRIMARY KEY REFERENCES action_items(id) ON DELETE CASCADE,
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, speakerId TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE participant_fts USING fts5(text,meetingId UNINDEXED,segmentId UNINDEXED);
  `
}, {
  version: 11,
  sql: `CREATE TABLE claim_evidence (
    meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
    targetId TEXT NOT NULL, quote TEXT NOT NULL, PRIMARY KEY(meetingId,targetId)
  );`
}, {
  version: 12,
  sql: `CREATE TABLE ask_conversations (
    id INTEGER PRIMARY KEY, scope TEXT NOT NULL, question TEXT NOT NULL,
    result TEXT NOT NULL, createdAt INTEGER NOT NULL
  );`
}, {
  version: 13,
  sql: `
    CREATE TABLE transcript_versions (
      id TEXT PRIMARY KEY, meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL,
      createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, segments TEXT NOT NULL DEFAULT '[]',
      processedSeconds REAL NOT NULL DEFAULT 0, totalSeconds REAL NOT NULL DEFAULT 0, error TEXT,
      sourceUnknown INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE transcript_selection (
      meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
      versionId TEXT NOT NULL REFERENCES transcript_versions(id)
    );
    CREATE TABLE version_note_evidence (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      targetId TEXT NOT NULL, segmentId TEXT NOT NULL, PRIMARY KEY(meetingId,targetId,segmentId)
    );
    CREATE VIRTUAL TABLE workspace_transcript_fts USING fts5(
      text,meetingId UNINDEXED,segmentId UNINDEXED,source UNINDEXED,speaker UNINDEXED,
      startMs UNINDEXED,endMs UNINDEXED,rawText UNINDEXED,
      tokenize='unicode61 remove_diacritics 2',prefix='2 3 4'
    );
  `
}, {
  version:14,
  sql:`CREATE VIRTUAL TABLE workspace_action_fts USING fts5(text,meetingId UNINDEXED,targetId UNINDEXED,tokenize='unicode61 remove_diacritics 2',prefix='2 3 4');`
}, {
  version:15,
  sql:`
    CREATE TABLE IF NOT EXISTS meeting_participants (
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      speakerId TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('mic','system')),
      displayName TEXT, PRIMARY KEY(meetingId,speakerId)
    );
    CREATE TABLE IF NOT EXISTS action_owners (
      actionId TEXT PRIMARY KEY REFERENCES action_items(id) ON DELETE CASCADE,
      meetingId TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, speakerId TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS participant_fts USING fts5(text,meetingId UNINDEXED,segmentId UNINDEXED);

CREATE TABLE IF NOT EXISTS meeting_progress (
    meetingId TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
    stage TEXT NOT NULL, completed INTEGER NOT NULL, total INTEGER, message TEXT NOT NULL
  );`
}]

export function migrate(db: Database.Database): void {
  // MeetingStore makes a WAL-consistent managed backup before calling migrate.
  db.pragma('foreign_keys = ON')
  db.pragma('journal_mode = WAL')
  db.pragma('secure_delete = ON')
  db.pragma('busy_timeout = 5000')
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, appliedAt INTEGER NOT NULL)')
  const current = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get() as { version: number | null }
  if ((current.version ?? 0) > migrations.at(-1)!.version) throw new Error('This database requires a newer Vinxa version.')
  for (const migration of migrations) {
    db.transaction(() => {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(migration.version)) return
      db.exec(migration.sql)
      db.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(migration.version, Date.now())
    }).immediate()
  }
  // Both branches introduced a version 6 migration. Databases opened on main
  // already have refinement data at that version, so add the other branch's
  // notes schema after the versioned migrations when it is absent.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='notes_sections'").get()) {
    db.transaction(() => db.exec(migrations[5].sql))()
  }
}
