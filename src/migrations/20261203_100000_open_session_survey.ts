import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// The 1-on-1 survey is open to anyone, signed in or not.
// - session_interest.user_id   no longer required (empty for visitors without an account)
// - session_interest.visitor   random ID kept in the visitor's browser, one answer per browser
// - session_interest.source    where the answer was given (Trades page / 1-on-1 page)
// Idempotent so a dev-push-drifted DB doesn't fail the deploy.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    DO $$ BEGIN CREATE TYPE "public"."enum_session_interest_source" AS ENUM('trades', 'one_on_one'); EXCEPTION WHEN duplicate_object THEN null; END $$;
    ALTER TABLE "session_interest" ALTER COLUMN "user_id" DROP NOT NULL;
    ALTER TABLE "session_interest" ADD COLUMN IF NOT EXISTS "visitor" varchar;
    ALTER TABLE "session_interest" ADD COLUMN IF NOT EXISTS "source" "enum_session_interest_source";
    CREATE UNIQUE INDEX IF NOT EXISTS "session_interest_visitor_idx" ON "session_interest" USING btree ("visitor");
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DELETE FROM "session_interest" WHERE "user_id" IS NULL;
    DROP INDEX IF EXISTS "session_interest_visitor_idx";
    ALTER TABLE "session_interest" DROP COLUMN IF EXISTS "source";
    ALTER TABLE "session_interest" DROP COLUMN IF EXISTS "visitor";
    ALTER TABLE "session_interest" ALTER COLUMN "user_id" SET NOT NULL;
    DROP TYPE IF EXISTS "public"."enum_session_interest_source";
  `)
}
