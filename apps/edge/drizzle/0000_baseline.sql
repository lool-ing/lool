-- 0000_baseline.sql
-- Authored for lool. Not ported from upstream.
-- Hand-written. The whole schema as one migration; no older database is
-- carried over. Later migrations are hand-written too, with a strictly
-- increasing `when` in meta/_journal.json (ADR-0004). The Eventor register
-- lives in a file of its own (src/db/eventorRegister.ts).

CREATE TABLE `competitions` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`date` text NOT NULL,
	`receipt_template` text DEFAULT 'classic' NOT NULL,
	`auto_print` integer DEFAULT false NOT NULL,
	`created_at_ms` integer NOT NULL,
	`race_started_at_ms` integer,
	`liveresultat_id` text,
	`eventor_event_id` integer,
	`timing_format` text DEFAULT 'seconds',
	`max_time_sec` integer,
	`clock_offset_min` integer,
	`roc_competition_id` text,
	`roc_enabled` integer DEFAULT 0 NOT NULL,
	`roc_start_id` integer,
	`roc_last_id` integer,
	`roc_controls` text,
	`roc_start_codes` text,
	`roc_check_codes` text,
	`roc_finish_codes` text,
	`level` text,
	`distance` text,
	`card_fee` integer,
	`checkunit_cards` text,
	`checkunit_overflow` integer,
	`checkunit_read_at_ms` integer,
	`retention_hold_since_ms` integer,
	-- The "Gissa din tid" form (ADR-0019).
	`result_form` text DEFAULT 'standard' NOT NULL,
	`theme` text DEFAULT 'none' NOT NULL,
	`worst_label` text,
	`planned_start_ms` integer,
	`organiser_count` integer DEFAULT 2 NOT NULL,
	`results_revealed` integer DEFAULT false NOT NULL,
	`organiser_rule` text DEFAULT 'furthest' NOT NULL,
	`organiser_scope` text DEFAULT 'class' NOT NULL,
	`winner_scope` text DEFAULT 'class' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_competitions_eventor_event_id`
  ON `competitions` (`eventor_event_id`)
  WHERE `eventor_event_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `classes` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`name` text NOT NULL,
	`short_name` text,
	`first_start_ms` integer,
	`start_interval_sec` integer,
	`max_time_sec` integer,
	`course_id` text REFERENCES `courses`(`id`) ON DELETE SET NULL,
	`no_timing` integer DEFAULT false NOT NULL,
	`start_method` text DEFAULT 'auto' NOT NULL,
	`class_kind` text,
	`age_class` integer,
	`class_kind_source` text,
	`bib_prefix` text,
	`bib_base` integer,
	`start_name` text,
	`entry_fee` integer,
	`youth_entry_fee` integer,
	`late_fee_pct` integer,
	`eventor_entry_fee_id` integer,
	`eventor_youth_fee_id` integer,
	`eventor_late_fee_id` integer,
	`guesses` integer DEFAULT true NOT NULL,
	`counts_worst` integer DEFAULT true NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `classes_name_per_comp` ON `classes` (`competition_id`,`name`);
--> statement-breakpoint
CREATE TABLE `clubs` (
	`name` text PRIMARY KEY NOT NULL,
	`last_seen_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `competitors` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`name` text NOT NULL,
	`club` text,
	`class_id` text NOT NULL,
	`card_number` integer,
	`consent_at_ms` integer,
	`consent_status` text DEFAULT 'explicit' NOT NULL,
	`scrubbed_at_ms` integer,
	`source` text DEFAULT 'walkup' NOT NULL,
	`start_time_ms` integer,
	`eventor_person_id` integer,
	`seed_group` integer,
	`input_time_ms` integer,
	`input_status` text,
	`bib` text,
	`entry_fee` integer,
	`late_fee` integer,
	`birth_year` integer,
	`eventor_entry_fee_id` integer,
	`eventor_late_fee_id` integer,
	`card_fee` integer,
	`paid_amount` integer DEFAULT 0 NOT NULL,
	`paid_method` text,
	`protected` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`class_id`) REFERENCES `classes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `competitors_card_per_comp` ON `competitors` (`competition_id`,`card_number`) WHERE "competitors"."card_number" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX `competitors_bib_per_comp` ON `competitors` (`competition_id`,`bib`) WHERE "competitors"."bib" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `config` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `controls` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`code` integer NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `controls_code_per_comp` ON `controls` (`competition_id`,`code`);
--> statement-breakpoint
CREATE TABLE `courses` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`name` text NOT NULL,
	`class_id` text,
	`length_m` integer,
	`climb_m` integer,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`class_id`) REFERENCES `classes`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `course_controls` (
	`id` text PRIMARY KEY NOT NULL,
	`course_id` text NOT NULL,
	`control_id` text NOT NULL,
	`order_idx` integer NOT NULL,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`control_id`) REFERENCES `controls`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_controls_order` ON `course_controls` (`course_id`,`order_idx`);
--> statement-breakpoint
CREATE TABLE `course_replacements` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`course_id` text NOT NULL,
	`control_code` integer NOT NULL,
	`alternative_code` integer NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`course_id`) REFERENCES `courses`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `course_replacements_unique` ON `course_replacements` (`course_id`,`control_code`,`alternative_code`);
--> statement-breakpoint
CREATE TABLE `hired_cards` (
	`competition_id` text NOT NULL,
	`card_number` integer NOT NULL,
	`marked_at_ms` integer NOT NULL,
	`returned_at_ms` integer,
	`contact_name` text,
	`contact_phone` text,
	`contact_email` text,
	`note` text,
	`fee` integer,
	PRIMARY KEY(`competition_id`, `card_number`),
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `event_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`competition_id` text NOT NULL,
	`code` text NOT NULL,
	`role` text NOT NULL,
	`expires_at_ms` integer NOT NULL,
	`revoked_at_ms` integer,
	`created_at_ms` integer NOT NULL,
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_event_codes_comp_code` ON `event_codes` (`competition_id`,`code`);
--> statement-breakpoint
CREATE INDEX `idx_event_codes_comp_active` ON `event_codes` (`competition_id`,`expires_at_ms`);
--> statement-breakpoint

-- The event log (ADR-0003).
CREATE TABLE `events` (
	`node_id` text NOT NULL,
	`local_seq` integer NOT NULL,
	`competition_id` text,
	`event_type` text NOT NULL,
	`event_time_ms` integer NOT NULL,
	`recorded_at_ms` integer NOT NULL,
	`payload` text NOT NULL,
	-- How the event came in (EVENT_SOURCES in src/db/schema.ts) and who made it.
	`source` text NOT NULL,
	`actor` text,
	PRIMARY KEY(`node_id`, `local_seq`),
	FOREIGN KEY (`competition_id`) REFERENCES `competitions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_events_time` ON `events` (`event_time_ms`);
--> statement-breakpoint
CREATE INDEX `idx_events_comp` ON `events` (`competition_id`);
--> statement-breakpoint
CREATE INDEX `idx_events_comp_type` ON `events` (`competition_id`,`event_type`);
--> statement-breakpoint
-- A radio punch is stored once per source row (its idempotency key).
CREATE UNIQUE INDEX `uq_events_radio_punch` ON `events` (`competition_id`, json_extract(`payload`, '$.idempotency_key')) WHERE `event_type` = 'radio_punch';
--> statement-breakpoint
-- Append-only: no event is ever changed or deleted.
CREATE TRIGGER events_no_update BEFORE UPDATE ON events
  BEGIN SELECT RAISE(ABORT, 'events table is append-only'); END;
--> statement-breakpoint
CREATE TRIGGER events_no_delete BEFORE DELETE ON events
  BEGIN SELECT RAISE(ABORT, 'events table is append-only'); END;
--> statement-breakpoint

-- MeOS's own lists, mirrored over MOP.
CREATE TABLE `meos_classes` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`ord` integer,
	`last_mop_update_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meos_clubs` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`nat` text,
	`last_mop_update_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `meos_competitors` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`class_id` integer,
	`org_id` integer,
	`status_code` integer DEFAULT 0 NOT NULL,
	`start_time_tenths` integer,
	`running_time_tenths` integer,
	`bib` text,
	`card_number` integer,
	`last_mop_update_ms` integer NOT NULL
);
