import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Q&A without a fixed day: questions are answered as they come in, "usually within a
// week, two weeks at the latest".
// - membership_config.qa_answer_within_days  the "at the latest" part, in days
// - membership_config.qa_cadence / qa_anchor_date (weekly or bi-weekly rounds) are gone
// Idempotent so a dev-push-drifted DB doesn't fail the deploy.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "qa_answer_within_days" numeric DEFAULT 14 NOT NULL;
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "qa_cadence";
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "qa_anchor_date";
    DROP TYPE IF EXISTS "public"."enum_membership_config_qa_cadence";
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN CREATE TYPE "public"."enum_membership_config_qa_cadence" AS ENUM('weekly', 'biweekly'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "qa_cadence" "enum_membership_config_qa_cadence" DEFAULT 'biweekly' NOT NULL;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "qa_anchor_date" timestamp(3) with time zone;
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "qa_answer_within_days";
  `)
}
