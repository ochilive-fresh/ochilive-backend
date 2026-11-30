# Ochi Live backend

## Deploy to Render

Create a Render Web Service from this repository and use the included `render.yaml` Blueprint. The service uses `npm ci`, starts with `npm start`, and exposes `/healthz` for Render health checks. Render supplies the listening `PORT`.

Signup creates the account immediately and does not send an email verification code. SMTP settings are used only for password-reset email.

Set the prompted environment variables in Render:

- Required for persistent application data and authentication: `DATABASE_URL` (PostgreSQL connection string, e.g. Neon), `AUTH_SECRET`.
- Optional: `ADMIN_EMAILS` — comma-separated emails granted `role: "admin"` on signup/login for the `/api/admin/*` console endpoints. See `ochilive/docs/ADMIN_API.md`.
- Required for frontend/API access: `FRONTEND_URL`, `CORS_ORIGIN`, `BACKEND_PUBLIC_URL`.
- Required only for password reset emails: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`.
- Needed only when enabling their respective features: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `CLOUDINARY_URL`, `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `PAYSTACK_SECRET_KEY`.
- Optional feed-ad configuration: `OCHI_FEED_AD_VIDEO_URL`, `OCHI_FEED_AD_NAME`, `OCHI_FEED_AD_TITLE`, `OCHI_FEED_AD_DESCRIPTION`, `OCHI_FEED_AD_CTA`, `OCHI_FEED_AD_URL`. Without a video URL the feed shows an Ochi house-ad creative instead.

Room contest rounds are recorded in PostgreSQL, and the most-liked post across both rooms is finalized at the next request after the Sunday-to-Sunday round ends.

Automatic Rooms prize transfers require `PAYSTACK_SECRET_KEY`, PostgreSQL, and a winner's payout recipient saved in Rooms. Paystack bank/recipient support depends on currency and country; unsupported currencies remain pending for manual payout. Set `USD_TO_NGN_RATE` to the approved NGN-per-USD rate before a winner selects NGN; the transfer is calculated from the $7 prize at that rate. Recipient account numbers are sent directly to Paystack and are not stored by Ochi; only the Paystack recipient code, bank name, account name, and last four digits are retained. Use Paystack test credentials and a test account to verify the transfer workflow before enabling live keys.

Set `FRONTEND_URL` and `CORS_ORIGIN` to the deployed Vercel origin (for example `https://your-app.vercel.app`, without a trailing slash). `CORS_ORIGIN` can contain a comma-separated list when multiple exact origins are needed. Set `BACKEND_PUBLIC_URL` to the Render service origin. If using Google sign-in, register `${BACKEND_PUBLIC_URL}/api/auth/google/callback` as the OAuth redirect URI.

Use the Render service origin plus `/api` as the frontend `VITE_API_URL`, and the service origin as `VITE_SOCKET_URL`.
