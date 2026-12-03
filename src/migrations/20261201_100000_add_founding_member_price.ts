import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Founding-member price:
// - membership_config.founding_*                 switch + founding monthly/yearly price
// - membership_config.paypal_founding_*_plan_id  PayPal plans at the founding price
// - membership_config regular price defaults 15 / 150
// - users.membership_price, membership_founding_member  the price a member subscribed at
// Idempotent so a dev-push-drifted DB doesn't fail the deploy.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "founding_active" boolean DEFAULT true;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "founding_monthly_price" numeric DEFAULT 12;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "founding_yearly_price" numeric DEFAULT 120;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "paypal_founding_monthly_plan_id" varchar;
    ALTER TABLE "membership_config" ADD COLUMN IF NOT EXISTS "paypal_founding_yearly_plan_id" varchar;
    ALTER TABLE "membership_config" ALTER COLUMN "monthly_price" SET DEFAULT 15;
    ALTER TABLE "membership_config" ALTER COLUMN "yearly_price" SET DEFAULT 150;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_price" numeric;
    ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "membership_founding_member" boolean;
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_founding_member";
    ALTER TABLE "users" DROP COLUMN IF EXISTS "membership_price";
    ALTER TABLE "membership_config" ALTER COLUMN "yearly_price" SET DEFAULT 190;
    ALTER TABLE "membership_config" ALTER COLUMN "monthly_price" SET DEFAULT 19;
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "paypal_founding_yearly_plan_id";
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "paypal_founding_monthly_plan_id";
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "founding_yearly_price";
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "founding_monthly_price";
    ALTER TABLE "membership_config" DROP COLUMN IF EXISTS "founding_active";
  `)
}
