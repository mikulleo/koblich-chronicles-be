import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Paid membership:
// - users.membership_*            cached membership state (PayPal subscription or granted by hand)
//                                 plus the contract record: consent, withdrawal, refund, reminder
// - weekly_notes                  the weekly market note (teaser public, content members-only)
// - member_questions              written Q&A
// - session_requests              1-on-1 requests (approve → pay → confirmed)
// - session_interest              answers to the 1-on-1 survey (would you use it, at what price)
// - membership_config (global)    on/off switch, prices, PayPal plan IDs
// Idempotent so a dev-push-drifted DB doesn't fail the deploy.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN CREATE TYPE "public"."enum_users_membership_status" AS ENUM('none', 'active', 'cancelled', 'past_due', 'expired'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_users_membership_plan" AS ENUM('monthly', 'yearly', 'complimentary'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_users_membership_provider" AS ENUM('paypal', 'manual'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_weekly_notes_status" AS ENUM('draft', 'published'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_member_questions_status" AS ENUM('open', 'answered', 'declined'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_session_requests_status" AS ENUM('requested', 'approved', 'confirmed', 'completed', 'declined', 'cancelled'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_session_requests_currency" AS ENUM('USD', 'EUR', 'CZK'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_membership_config_currency" AS ENUM('USD', 'EUR', 'CZK'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_membership_config_qa_cadence" AS ENUM('weekly', 'biweekly'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_membership_config_one_on_one_mode" AS ENUM('survey', 'requests', 'off'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_session_interest_would_use" AS ENUM('yes', 'maybe', 'no'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN CREATE TYPE "public"."enum_session_interest_price_range" AS ENUM('under_50', '50_99', '100_149', '150_249', '250_plus'); EXCEPTION WHEN duplicate_object THEN null; END $$;

    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_status" "enum_users_membership_status" DEFAULT 'none';
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_plan" "enum_users_membership_plan";
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_provider" "enum_users_membership_provider";
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_started_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_current_period_end" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_paypal_subscription_id" varchar;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_last_synced_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_email_notes" boolean DEFAULT true;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_subscription_started_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_terms_accepted_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_terms_version" varchar;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_withdrawn_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_refunded_at" timestamp(3) with time zone;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_renewal_reminder_for" timestamp(3) with time zone;
    CREATE INDEX IF NOT EXISTS "users_membership_membership_status_idx" ON "users" USING btree ("membership_status");
    CREATE INDEX IF NOT EXISTS "users_membership_membership_paypal_subscription_id_idx" ON "users" USING btree ("membership_paypal_subscription_id");

    CREATE TABLE IF NOT EXISTS "weekly_notes" (
      "id" serial PRIMARY KEY NOT NULL,
      "title" varchar NOT NULL,
      "teaser" varchar NOT NULL,
      "content" jsonb,
      "status" "enum_weekly_notes_status" DEFAULT 'draft' NOT NULL,
      "published_at" timestamp(3) with time zone,
      "email_members" boolean DEFAULT true,
      "email_sent_at" timestamp(3) with time zone,
      "email_recipients" numeric,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    CREATE INDEX IF NOT EXISTS "weekly_notes_published_at_idx" ON "weekly_notes" USING btree ("published_at");
    CREATE INDEX IF NOT EXISTS "weekly_notes_updated_at_idx" ON "weekly_notes" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "weekly_notes_created_at_idx" ON "weekly_notes" USING btree ("created_at");

    CREATE TABLE IF NOT EXISTS "member_questions" (
      "id" serial PRIMARY KEY NOT NULL,
      "excerpt" varchar,
      "user_id" integer NOT NULL,
      "question" varchar NOT NULL,
      "keep_private" boolean DEFAULT false,
      "status" "enum_member_questions_status" DEFAULT 'open' NOT NULL,
      "answer" jsonb,
      "answered_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    DO $$ BEGIN
      ALTER TABLE "member_questions" ADD CONSTRAINT "member_questions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    CREATE INDEX IF NOT EXISTS "member_questions_user_idx" ON "member_questions" USING btree ("user_id");
    CREATE INDEX IF NOT EXISTS "member_questions_status_idx" ON "member_questions" USING btree ("status");
    CREATE INDEX IF NOT EXISTS "member_questions_updated_at_idx" ON "member_questions" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "member_questions_created_at_idx" ON "member_questions" USING btree ("created_at");

    CREATE TABLE IF NOT EXISTS "session_requests" (
      "id" serial PRIMARY KEY NOT NULL,
      "excerpt" varchar,
      "user_id" integer NOT NULL,
      "topic" varchar NOT NULL,
      "availability" varchar,
      "status" "enum_session_requests_status" DEFAULT 'requested' NOT NULL,
      "price" numeric,
      "currency" "enum_session_requests_currency" DEFAULT 'USD',
      "duration_minutes" numeric DEFAULT 60,
      "response_note" varchar,
      "scheduled_at" timestamp(3) with time zone,
      "meeting_link" varchar,
      "paypal_order_id" varchar,
      "paid_at" timestamp(3) with time zone,
      "withdrawn_at" timestamp(3) with time zone,
      "refunded_at" timestamp(3) with time zone,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    DO $$ BEGIN
      ALTER TABLE "session_requests" ADD CONSTRAINT "session_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    CREATE INDEX IF NOT EXISTS "session_requests_user_idx" ON "session_requests" USING btree ("user_id");
    CREATE INDEX IF NOT EXISTS "session_requests_status_idx" ON "session_requests" USING btree ("status");
    CREATE INDEX IF NOT EXISTS "session_requests_paypal_order_id_idx" ON "session_requests" USING btree ("paypal_order_id");
    CREATE INDEX IF NOT EXISTS "session_requests_updated_at_idx" ON "session_requests" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "session_requests_created_at_idx" ON "session_requests" USING btree ("created_at");

    CREATE TABLE IF NOT EXISTS "session_interest" (
      "id" serial PRIMARY KEY NOT NULL,
      "user_id" integer NOT NULL,
      "would_use" "enum_session_interest_would_use" NOT NULL,
      "price_range" "enum_session_interest_price_range",
      "is_member" boolean DEFAULT false,
      "updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
      "created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
    );
    DO $$ BEGIN
      ALTER TABLE "session_interest" ADD CONSTRAINT "session_interest_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    CREATE UNIQUE INDEX IF NOT EXISTS "session_interest_user_idx" ON "session_interest" USING btree ("user_id");
    CREATE INDEX IF NOT EXISTS "session_interest_updated_at_idx" ON "session_interest" USING btree ("updated_at");
    CREATE INDEX IF NOT EXISTS "session_interest_created_at_idx" ON "session_interest" USING btree ("created_at");

    CREATE TABLE IF NOT EXISTS "membership_config" (
      "id" serial PRIMARY KEY NOT NULL,
      "enabled" boolean DEFAULT false,
      "currency" "enum_membership_config_currency" DEFAULT 'USD' NOT NULL,
      "monthly_price" numeric DEFAULT 19 NOT NULL,
      "yearly_price" numeric DEFAULT 190 NOT NULL,
      "paypal_monthly_plan_id" varchar,
      "paypal_yearly_plan_id" varchar,
      "not_sold_in" varchar DEFAULT 'GB',
      "max_open_questions" numeric DEFAULT 3 NOT NULL,
      "one_on_one_mode" "enum_membership_config_one_on_one_mode" DEFAULT 'survey' NOT NULL,
      "qa_cadence" "enum_membership_config_qa_cadence" DEFAULT 'biweekly' NOT NULL,
      "qa_anchor_date" timestamp(3) with time zone,
      "one_on_one_default_price" numeric DEFAULT 250,
      "one_on_one_duration_minutes" numeric DEFAULT 60,
      "updated_at" timestamp(3) with time zone,
      "created_at" timestamp(3) with time zone
    );

    -- Columns added after the tables were first drafted: stated separately so the migration is
    -- also correct on a database where an earlier draft of these tables already exists.
    ALTER TABLE "session_requests" ADD COLUMN IF NOT EXISTS "withdrawn_at" timestamp(3) with time zone;
    ALTER TABLE "session_requests" ADD COLUMN IF NOT EXISTS "refunded_at" timestamp(3) with time zone;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "not_sold_in" varchar DEFAULT 'GB';
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "qa_cadence" "enum_membership_config_qa_cadence" DEFAULT 'biweekly' NOT NULL;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "qa_anchor_date" timestamp(3) with time zone;
    ALTER TABLE "membership_config" ALTER COLUMN "one_on_one_default_price" SET DEFAULT 250;
    ALTER TABLE "membership_config" ALTER COLUMN "one_on_one_duration_minutes" SET DEFAULT 60;
    ALTER TABLE "session_requests" ALTER COLUMN "duration_minutes" SET DEFAULT 60;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "one_on_one_mode" "enum_membership_config_one_on_one_mode" DEFAULT 'survey' NOT NULL;
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "one_on_one_enabled";

    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "weekly_notes_id" integer;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "member_questions_id" integer;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "session_requests_id" integer;
    ALTER TABLE "payload_locked_documents_rels" ADD COLUMN IF NOT EXISTS "session_interest_id" integer;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_weekly_notes_fk" FOREIGN KEY ("weekly_notes_id") REFERENCES "public"."weekly_notes"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_member_questions_fk" FOREIGN KEY ("member_questions_id") REFERENCES "public"."member_questions"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_session_requests_fk" FOREIGN KEY ("session_requests_id") REFERENCES "public"."session_requests"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    DO $$ BEGIN
      ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_session_interest_fk" FOREIGN KEY ("session_interest_id") REFERENCES "public"."session_interest"("id") ON DELETE cascade ON UPDATE no action;
    EXCEPTION WHEN duplicate_object THEN null; END $$;
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_weekly_notes_id_idx" ON "payload_locked_documents_rels" USING btree ("weekly_notes_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_member_questions_id_idx" ON "payload_locked_documents_rels" USING btree ("member_questions_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_session_requests_id_idx" ON "payload_locked_documents_rels" USING btree ("session_requests_id");
    CREATE INDEX IF NOT EXISTS "payload_locked_documents_rels_session_interest_id_idx" ON "payload_locked_documents_rels" USING btree ("session_interest_id");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "weekly_notes_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "member_questions_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "session_requests_id";
    ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "session_interest_id";
    DROP TABLE IF EXISTS "weekly_notes" CASCADE;
    DROP TABLE IF EXISTS "member_questions" CASCADE;
    DROP TABLE IF EXISTS "session_requests" CASCADE;
    DROP TABLE IF EXISTS "session_interest" CASCADE;
    DROP TABLE IF EXISTS "membership_config" CASCADE;
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_status";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_plan";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_provider";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_started_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_current_period_end";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_paypal_subscription_id";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_last_synced_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_email_notes";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_subscription_started_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_terms_accepted_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_terms_version";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_withdrawn_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_refunded_at";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_renewal_reminder_for";
    DROP TYPE IF EXISTS "public"."enum_users_membership_status";
    DROP TYPE IF EXISTS "public"."enum_users_membership_plan";
    DROP TYPE IF EXISTS "public"."enum_users_membership_provider";
    DROP TYPE IF EXISTS "public"."enum_weekly_notes_status";
    DROP TYPE IF EXISTS "public"."enum_member_questions_status";
    DROP TYPE IF EXISTS "public"."enum_session_requests_status";
    DROP TYPE IF EXISTS "public"."enum_session_requests_currency";
    DROP TYPE IF EXISTS "public"."enum_membership_config_currency";
    DROP TYPE IF EXISTS "public"."enum_membership_config_qa_cadence";
    DROP TYPE IF EXISTS "public"."enum_membership_config_one_on_one_mode";
    DROP TYPE IF EXISTS "public"."enum_session_interest_would_use";
    DROP TYPE IF EXISTS "public"."enum_session_interest_price_range";
  `)
}
