# Dark Phoenix

AI-powered podcast video clipper. Upload a long-form podcast video, the backend
runs active-speaker detection + transcription + LLM-driven moment selection,
and the frontend serves the resulting short-form clips back to the user.

A LUNARTECH LABS project.

## Architecture

```
┌──────────────────────────┐        ┌──────────────────────────┐
│  ai-podcast-clipper-     │        │  ai-podcast-clipper-     │
│  frontend (Next.js 15)   │        │  backend (Modal/Python)  │
│                          │        │                          │
│  • Auth.js + Discord     │ HTTPS  │  • TalkNet ASD           │
│  • Prisma → Supabase PG  │ ─────▶ │  • WhisperX transcribe   │
│  • Stripe credit packs   │        │  • Gemini moment picker  │
│  • Inngest queue         │        │  • ffmpeg clip render    │
└──────────────────────────┘        └──────────────────────────┘
            │                                   │
            ▼                                   ▼
        AWS S3 ◀─── shared bucket: source uploads + rendered clips ──▶
```

The frontend authenticates the user, takes payment for credits, uploads the
source video to S3, then calls a Modal HTTPS endpoint. The Modal worker pulls
the source from S3, processes it, and writes clips back to S3 for the frontend
to surface.

## Repository layout

```
dark-phoenix/
├── .env                           ← single source of truth (gitignored)
├── .env.example                   template — copy to .env and fill in
├── ai-podcast-clipper-frontend/   Next.js (T3) app — UI, auth, billing
│   ├── src/                        app code (App Router)
│   ├── prisma/                     schema + migrations
│   └── next.config.js              loads ../.env via @next/env
└── ai-podcast-clipper-backend/    Python Modal app — GPU video processing
    ├── main.py                     Modal entrypoint
    ├── asd/                        TalkNet active-speaker detection
    ├── setup_modal_secret.py       loads ../.env into Modal Secret
    └── requirements.txt
```

## Prerequisites

- Node.js 20+ and npm
- Python 3.11+ (for the backend / Modal)
- A [Modal](https://modal.com) account with the CLI authenticated (`modal token new`)
- An AWS account with an S3 bucket
- A Supabase project (Postgres)
- A Stripe account (test mode is fine for development)
- A Discord application for OAuth
- A Google AI Studio API key for Gemini

## Setup

### 1. Configure environment variables

There is **one** environment file for the whole project, at the repo root:
[.env](.env). The frontend's
[next.config.js](ai-podcast-clipper-frontend/next.config.js) loads it via
`@next/env`'s `loadEnvConfig('..')`, and the backend's
[setup_modal_secret.py](ai-podcast-clipper-backend/setup_modal_secret.py)
reads the same file via `python-dotenv`.

```bash
cp .env.example .env
# then open .env and fill in real values
```

The `.env` file is gitignored. Never commit it. If you ever need to update
the schema (add/remove variables), edit
[src/env.js](ai-podcast-clipper-frontend/src/env.js) so the runtime
validation stays in sync.

### 2. Frontend

```bash
cd ai-podcast-clipper-frontend
npm install
npx prisma db push       # apply schema to your Supabase database
npm run dev              # http://localhost:3000
```

### 3. Backend (Modal)

```bash
cd ai-podcast-clipper-backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt

# Push your env values into a Modal Secret named "ai-podcast-clipper-secret"
python setup_modal_secret.py

# Deploy the worker
modal deploy main.py
```

`modal deploy` prints the two endpoint addresses. Paste them into
`PROCESS_VIDEO_ENDPOINT` and `YOUTUBE_DOWNLOAD_ENDPOINT` in `.env`, and keep them
out of Git. Then create a
[proxy auth token](https://modal.com/settings/proxy-auth-tokens) and put its two
halves in `MODAL_PROXY_KEY` and `MODAL_PROXY_SECRET`.

### 4. Approve yourself

New accounts can sign in but can't process videos until you approve them:

```bash
cd ai-podcast-clipper-frontend
node approve-user.js you@example.com            # add --revoke to undo
```

### 5. Stripe webhook (optional, for credit purchases)

For local development:

```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook
```

Copy the `whsec_…` secret it prints into `STRIPE_WEBHOOK_SECRET`.

## Common scripts

| Where | Command | What it does |
|-------|---------|--------------|
| frontend | `npm run dev` | Next.js dev server with Turbo |
| frontend | `npm run build` | Production build |
| frontend | `npm run check` | Lint + typecheck |
| frontend | `npm run db:studio` | Prisma Studio (DB GUI) |
| frontend | `npm run db:push` | Push schema to Postgres |
| backend  | `modal deploy main.py` | Deploy/redeploy the worker |
| backend  | `modal run main.py` | Run a one-off invocation |

## Security

- `.env` is gitignored. `.env.example` is the only env file that should ever
  be committed, and it must contain placeholders only.
- All secrets — AWS keys, Stripe keys, database password, NextAuth secret,
  Modal endpoint token, Gemini key — live in a single `.env`. Rotate them by
  generating new values in their respective consoles and pasting back.
- Both Modal endpoints use
  [proxy auth](https://modal.com/docs/guide/webhook-proxy-auth): Modal checks the
  token itself and refuses other requests before they reach this code. If a token
  may have leaked, delete it in Modal and create a new one.
- Each endpoint runs in at most one container, so requests queue instead of
  starting more GPUs. Also set a
  [workspace budget](https://modal.com/docs/guide/budgets).

## Who pays

Every video uses the GPU, storage and Gemini key of whoever deployed the app, not
of the person who uploads it. So only accounts the owner approved can upload or
process. Buying credits doesn't approve an account, because in Stripe's test mode
anyone can "pay" with a test card. Everyone else can deploy their own copy with
their own Modal, AWS and Gemini accounts, using the setup above.

## License

See [LICENSE.MD](LICENSE.MD).
