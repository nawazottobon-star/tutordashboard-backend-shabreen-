DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type
        WHERE typname = 'DraftLearningArtifactType'
    ) THEN
        CREATE TYPE "DraftLearningArtifactType" AS ENUM (
            'simulation',
            'tutor_prompt',
            'tutor_followup_prompt',
            'cold_call_prompt',
            'cohort_project'
        );
    END IF;
END $$;

CREATE TABLE "draft_quiz_sets" (
    "draft_quiz_set_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "course_id" UUID NOT NULL,
    "draft_topic_id" UUID NOT NULL,
    "title" TEXT,
    "subtitle" TEXT,
    "instructions" TEXT,
    "is_required" BOOLEAN NOT NULL DEFAULT TRUE,
    "pass_threshold_percent" INTEGER NOT NULL DEFAULT 70,
    "time_limit_seconds" INTEGER NOT NULL DEFAULT 60,
    "question_count" INTEGER NOT NULL DEFAULT 0,
    "questions_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
    "metadata_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "draft_quiz_sets_pkey" PRIMARY KEY ("draft_quiz_set_id"),
    CONSTRAINT "uq_draft_quiz_sets_topic" UNIQUE ("draft_topic_id"),
    CONSTRAINT "chk_draft_quiz_sets_pass_threshold" CHECK ("pass_threshold_percent" >= 0 AND "pass_threshold_percent" <= 100),
    CONSTRAINT "chk_draft_quiz_sets_time_limit" CHECK ("time_limit_seconds" > 0),
    CONSTRAINT "chk_draft_quiz_sets_question_count" CHECK ("question_count" >= 0),
    CONSTRAINT "fk_draft_quiz_sets_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("course_id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "fk_draft_quiz_sets_topic" FOREIGN KEY ("draft_topic_id") REFERENCES "draft_topics" ("topic_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_draft_quiz_sets_course"
    ON "draft_quiz_sets"("course_id");

CREATE INDEX "idx_draft_quiz_sets_topic"
    ON "draft_quiz_sets"("draft_topic_id");

CREATE TABLE "draft_offering_configs" (
    "draft_offering_config_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "course_id" UUID NOT NULL,
    "program_type" "ProgramType" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
    "price_cents" INTEGER NOT NULL DEFAULT 0,
    "application_required" BOOLEAN NOT NULL DEFAULT FALSE,
    "assessment_required" BOOLEAN NOT NULL DEFAULT FALSE,
    "seat_limit" INTEGER,
    "waitlist_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
    "assessment_intro_title" TEXT,
    "assessment_intro_text" TEXT,
    "assessment_questions_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
    "settings_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "metadata_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "draft_offering_configs_pkey" PRIMARY KEY ("draft_offering_config_id"),
    CONSTRAINT "uq_draft_offering_configs_course_program_title" UNIQUE ("course_id", "program_type", "title"),
    CONSTRAINT "chk_draft_offering_configs_price" CHECK ("price_cents" >= 0),
    CONSTRAINT "chk_draft_offering_configs_seat_limit" CHECK ("seat_limit" IS NULL OR "seat_limit" > 0),
    CONSTRAINT "fk_draft_offering_configs_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("course_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_draft_offering_configs_course"
    ON "draft_offering_configs"("course_id");

CREATE INDEX "idx_draft_offering_configs_program_type"
    ON "draft_offering_configs"("course_id", "program_type");

CREATE TABLE "draft_learning_artifacts" (
    "draft_artifact_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "course_id" UUID NOT NULL,
    "draft_topic_id" UUID,
    "module_no" INTEGER,
    "artifact_type" "DraftLearningArtifactType" NOT NULL,
    "parent_artifact_id" UUID,
    "batch_no" INTEGER,
    "program_type" "ProgramType",
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "title" TEXT,
    "prompt_text" TEXT,
    "helper_text" TEXT,
    "answer_text" TEXT,
    "payload_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "settings_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "metadata_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
    "created_by" UUID,
    "updated_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "draft_learning_artifacts_pkey" PRIMARY KEY ("draft_artifact_id"),
    CONSTRAINT "chk_draft_learning_artifacts_display_order" CHECK ("display_order" >= 0),
    CONSTRAINT "chk_draft_learning_artifacts_batch_no" CHECK ("batch_no" IS NULL OR "batch_no" > 0),
    CONSTRAINT "fk_draft_learning_artifacts_course" FOREIGN KEY ("course_id") REFERENCES "courses" ("course_id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "fk_draft_learning_artifacts_topic" FOREIGN KEY ("draft_topic_id") REFERENCES "draft_topics" ("topic_id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "fk_draft_learning_artifacts_parent" FOREIGN KEY ("parent_artifact_id") REFERENCES "draft_learning_artifacts" ("draft_artifact_id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_draft_learning_artifacts_course"
    ON "draft_learning_artifacts"("course_id");

CREATE INDEX "idx_draft_learning_artifacts_topic"
    ON "draft_learning_artifacts"("draft_topic_id");

CREATE INDEX "idx_draft_learning_artifacts_type"
    ON "draft_learning_artifacts"("artifact_type");

CREATE INDEX "idx_draft_learning_artifacts_course_type"
    ON "draft_learning_artifacts"("course_id", "artifact_type");

CREATE INDEX "idx_draft_learning_artifacts_parent"
    ON "draft_learning_artifacts"("parent_artifact_id");
