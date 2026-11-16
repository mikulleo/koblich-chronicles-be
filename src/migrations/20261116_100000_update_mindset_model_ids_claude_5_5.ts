import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Moves the mindset AI config onto Claude Sonnet 5.5 / Opus 5.5. The Payload
// config was updated first; this migration recreates the Postgres enum and
// remaps the stored value so the saved global stays valid.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "mindset_config" ALTER COLUMN "ai_config_model" DROP DEFAULT;

    CREATE TYPE "public"."enum_mindset_config_ai_config_model_new" AS ENUM('claude-sonnet-5-5', 'claude-opus-5-5');

    ALTER TABLE "mindset_config"
      ALTER COLUMN "ai_config_model" TYPE "public"."enum_mindset_config_ai_config_model_new"
      USING (
        CASE "ai_config_model"::text
          WHEN 'claude-opus-5' THEN 'claude-opus-5-5'
          ELSE 'claude-sonnet-5-5'
        END::"public"."enum_mindset_config_ai_config_model_new"
      );

    DROP TYPE "public"."enum_mindset_config_ai_config_model";
    ALTER TYPE "public"."enum_mindset_config_ai_config_model_new" RENAME TO "enum_mindset_config_ai_config_model";

    ALTER TABLE "mindset_config" ALTER COLUMN "ai_config_model" SET DEFAULT 'claude-sonnet-5-5';
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "mindset_config" ALTER COLUMN "ai_config_model" DROP DEFAULT;

    CREATE TYPE "public"."enum_mindset_config_ai_config_model_old" AS ENUM('claude-sonnet-5', 'claude-opus-5');

    ALTER TABLE "mindset_config"
      ALTER COLUMN "ai_config_model" TYPE "public"."enum_mindset_config_ai_config_model_old"
      USING (
        CASE "ai_config_model"::text
          WHEN 'claude-opus-5-5' THEN 'claude-opus-5'
          ELSE 'claude-sonnet-5'
        END::"public"."enum_mindset_config_ai_config_model_old"
      );

    DROP TYPE "public"."enum_mindset_config_ai_config_model";
    ALTER TYPE "public"."enum_mindset_config_ai_config_model_old" RENAME TO "enum_mindset_config_ai_config_model";

    ALTER TABLE "mindset_config" ALTER COLUMN "ai_config_model" SET DEFAULT 'claude-sonnet-5';
  `)
}
