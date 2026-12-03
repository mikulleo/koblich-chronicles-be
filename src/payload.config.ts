// storage-adapter-import-placeholder
import { postgresAdapter } from '@payloadcms/db-postgres'
import { nodemailerAdapter } from '@payloadcms/email-nodemailer'
import nodemailer from 'nodemailer'

import sharp from 'sharp' // sharp-import
import path from 'path'
import { buildConfig, PayloadRequest } from 'payload'
import { fileURLToPath } from 'url'

// Import collections
import { Categories } from '@/collections/Categories'
import { Media } from '@/collections/Media'
import { Pages } from '@/collections/Pages'
import { Posts } from '@/collections/Posts'
import { Users } from '@/collections/Users'
import { Tags } from '@/collections/Tags'
import { Tickers } from '@/collections/Tickers'
import { Charts } from '@/collections/Charts'
import { Trades } from '@/collections/Trades'
import { Donations } from '@/collections/Donations'
import { MentalCheckIns } from '@/collections/MentalCheckIns'
import { MindsetJournal } from '@/collections/MindsetJournal'
import { DisciplineRules } from '@/collections/DisciplineRules'
import { DisciplineLog } from '@/collections/DisciplineLog'
import { MindsetEvaluations } from '@/collections/MindsetEvaluations'
import { TradeSubmissions } from '@/collections/TradeSubmissions'
import { GymActivity } from '@/collections/GymActivity'
import { WeeklyNotes } from '@/collections/WeeklyNotes'
import { MemberQuestions } from '@/collections/MemberQuestions'
import { SessionRequests } from '@/collections/SessionRequests'
import { SessionInterest } from '@/collections/SessionInterest'
import { MembershipConfig } from '@/globals/MembershipConfig'
import { membershipEndpoints } from '@/membership/endpoints'
import { startMembershipScheduler } from '@/membership/scheduler'
import { Footer } from '@/Footer/config'
import { Header } from '@/Header/config'
import { MindsetConfig } from '@/globals/MindsetConfig'
import { plugins } from '@/plugins'
import { defaultLexical } from '@/fields/defaultLexical'
import { lexicalEditor } from '@payloadcms/richtext-lexical' // Claude add
import { getServerSideURL } from '@/utilities/getURL'
import { startTradeStatsScheduler } from '@/utilities/tradeStats'

// Import admin customizations
//import { createStatsPage } from './admin/stats';

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

/**
 * Testing real email delivery without mailing real people: when EMAIL_OVERRIDE_TO is set,
 * every email this server sends goes to that one address instead (the intended recipient
 * is shown at the start of the subject). Used by `pnpm dev:local`, whose database is a
 * copy of production with real users in it. Never set it on the live site.
 */
function onlyTo<T extends nodemailer.Transporter>(transport: T, override: string | undefined): T {
  const to = override?.trim()
  if (!to) return transport
  const send = transport.sendMail.bind(transport) as (...args: unknown[]) => unknown
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ;(transport as any).sendMail = (mail: nodemailer.SendMailOptions, ...rest: unknown[]) =>
    send(
      {
        ...mail,
        to,
        cc: undefined,
        bcc: undefined,
        subject: `[test, was for ${String(mail.to)}] ${mail.subject ?? ''}`,
      },
      ...rest,
    )
  return transport
}

const PAYLOAD_SECRET =
  process.env.PAYLOAD_SECRET || 'temporary_secret_for_build_only_not_for_production'

export default buildConfig({
  admin: {
    components: {
      // The `BeforeLogin` component renders a message that you see while logging into your admin panel.
      // Feel free to delete this at any time. Simply remove the line below and the import `BeforeLogin` statement on line 15.
      beforeLogin: ['@/components/BeforeLogin'],
      // The `BeforeDashboard` component renders the 'welcome' block that you see after logging into your admin panel.
      // Feel free to delete this at any time. Simply remove the line below and the import `BeforeDashboard` statement on line 15.
      beforeDashboard: ['@/components/BeforeDashboard'],
      // Add our custom stats navigation link
      afterNavLinks: ['@/components/StatsNavLink'],
      // Add custom admin components - Claude addition
      /* views: {
        Statistics: createStatsPage(),
      }, 
      css: path.resolve(__dirname, 'admin/scss/custom.scss'), */
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
    user: Users.slug,
    livePreview: {
      url: 'https://koblich-chronicles-be-production.up.railway.app',
      collections: ['pages', 'trades', 'media'],
      breakpoints: [
        {
          label: 'Mobile',
          name: 'mobile',
          width: 375,
          height: 667,
        },
        {
          label: 'Tablet',
          name: 'tablet',
          width: 768,
          height: 1024,
        },
        {
          label: 'Desktop',
          name: 'desktop',
          width: 1440,
          height: 900,
        },
      ],
    },
  },
  // This config helps us configure global or default features that the other editors can inherit
  editor: defaultLexical,
  email: nodemailerAdapter({
    defaultFromAddress: process.env.SMTP_FROM_ADDRESS || 'noreply@koblich-chronicles.com',
    defaultFromName: process.env.SMTP_FROM_NAME || 'Koblich Chronicles',
    skipVerify: true,
    transport: process.env.SMTP_HOST
      ? onlyTo(
          nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT) || 465,
            secure: process.env.SMTP_SECURE !== 'false',
            auth: {
              user: process.env.SMTP_USER,
              pass: process.env.SMTP_PASS,
            },
          }),
          process.env.EMAIL_OVERRIDE_TO,
        )
      : process.env.NODE_ENV === 'production'
        ? // No network call to api.nodemailer.com during Docker builds; emails are logged, not sent
          nodemailer.createTransport({ jsonTransport: true })
        : undefined, // Falls back to ethereal test account in dev when SMTP is not configured
  }),
  db: postgresAdapter({
    // Dev schema push (drizzle) is on by default outside production. Set
    // PAYLOAD_DB_PUSH=false when pointing a local script at a shared/PROD DB,
    // so the local (not yet deployed) schema is never pushed to it.
    push: process.env.PAYLOAD_DB_PUSH === 'false' ? false : undefined,
    pool: {
      connectionString: process.env.DATABASE_URI || '',
      // Connection pool configuration to prevent transaction timeouts
      max: 20, // Maximum number of connections in the pool
      idleTimeoutMillis: 30000, // How long a connection can remain idle before being closed
      connectionTimeoutMillis: 5000, // How long to wait for a connection
      statement_timeout: 30000, // Terminate any statement that takes more than 30 seconds
      allowExitOnIdle: true, // Allow the pool to exit cleanly
    },
  }),
  collections: [Pages, Posts, Media, Categories, Users, Tags, Tickers, Charts, Trades, Donations, MentalCheckIns, MindsetJournal, DisciplineRules, DisciplineLog, MindsetEvaluations, TradeSubmissions, GymActivity, WeeklyNotes, MemberQuestions, SessionRequests, SessionInterest],
  cors: {
    origins: [
      getServerSideURL(),
      process.env.PAYLOAD_PUBLIC_SERVER_URL,
      'http://localhost:3000',
      'http://localhost:3001',
      'https://host.plasmicdev.com',
      'https://koblich-chronicles-fe-3g6s-leos-mikulkas-projects.vercel.app',
      'https://koblich-chronicles-fe-3g6s.vercel.app',
      'https://www.koblich-chronicles.com',
      // Extra origins for local work on other ports, comma-separated
      ...(process.env.EXTRA_CORS_ORIGINS?.split(',').map((origin) => origin.trim()) ?? []),
    ].filter((v): v is string => Boolean(v)),
    headers: ['Content-Range', 'X-Total-Count'],
  },
  globals: [Header, Footer, MindsetConfig, MembershipConfig],
  endpoints: membershipEndpoints,
  onInit: async (payload) => {
    // Daily 10:00 (Prague) refresh of the trade statistics snapshot
    startTradeStatsScheduler(payload)
    // Reminder email before a yearly membership renews
    startMembershipScheduler(payload)
  },
  /*meta: {
    titleSuffix: '- Koblich Chronicles',
    favicon: '/assets/favicon.ico',
    ogImage: '/assets/og-image.jpg',
  }, Claude addition */
  plugins: [
    ...plugins,
    //storage-adapter-placeholder
  ],
  //secret: process.env.PAYLOAD_SECRET,
  secret: PAYLOAD_SECRET,
  sharp,
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  graphQL: {
    schemaOutputFile: path.resolve(dirname, 'generated-schema.graphql'),
  },
  csrf: [
    // Add your frontend URL here
    process.env.PAYLOAD_PUBLIC_SERVER_URL || 'http://localhost:3000',
    'http://localhost:3001',
    'https://host.plasmicdev.com',
    'https://koblich-chronicles-fe-3g6s-leos-mikulkas-projects.vercel.app',
    'https://koblich-chronicles-fe-3g6s.vercel.app',
    'https://www.koblich-chronicles.com',
  ],
  jobs: {
    access: {
      run: ({ req }: { req: PayloadRequest }): boolean => {
        // Sign-up is public, so only admins may run jobs
        if (req.user) return Boolean(req.user.roles?.includes('admin'))

        // If there is no logged in user, then check
        // for the Vercel Cron secret to be present as an
        // Authorization header:
        const authHeader = req.headers.get('authorization')
        // Without the guard an unset secret would accept the literal "Bearer undefined"
        return (
          Boolean(process.env.CRON_SECRET) && authHeader === `Bearer ${process.env.CRON_SECRET}`
        )
      },
    },
    tasks: [],
  },
})
