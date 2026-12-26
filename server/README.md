# Council of Foods Server

## Overview
The backend server for the Council of Foods application, built with Node.js, Express, Socket.IO, and MongoDB. It manages the conversation flow, drives text and audio generation through the configured providers, and handles client connections.

## Testing
We utilize **Vitest** for unit and integration testing. There are three testing modes available to balance speed, cost, and realism.

### 1. Mock Mode (Default)
Runs tests with the conversation model, the voices and the database mocked. This is the fastest and cheapest mode, ideal for local development and logic verification.
```bash
npm test
```

### 2. Fast Mode
Runs tests against the **real conversation model** (Inworld router, or Mistral's API for a `mistral-direct/` model).
- **Skips Audio Generation** to save time and bandwidth.
- Uses configuration from `test-options.json`.
- Requires `INWORLD_API_KEY` (and `MISTRAL_API_KEY` for a `mistral-direct/` model) in `.env`.
```bash
npm run test:fast
```

### 3. Full Mode
Runs tests against the **real providers** using production settings.
- **Generates Audio** with the models in `ttsModels` (Inworld, ElevenLabs).
- Uses configuration from `global-options.json`.
- Tests full conversation lengths.
```bash
npm run test:full
```

## Email and installations
Email goes through Brevo's transactional API (`MailService`), from `COUNCIL_MAIL_FROM`. The sender name ("Council of Foods") also titles the emails. Without `COUNCIL_BREVO_API_KEY` and `COUNCIL_MAIL_FROM`, nothing is emailed.

An installation's devices — the bridge on the museum Mac and the room power plugs — call `/api/installation/*` with one shared key, `X-Installation-Key` (`COUNCIL_INSTALLATION_KEY`, 16+ characters; unset → 503). Staff paste it on `#staff`, which hands it to the bridge, and into each plug's script.
- `GET /api/installation/venues` lists `COUNCIL_VENUES`, with addresses masked, so the bridge can check a venue the staff page hands it.
- `POST /api/installation/printer-alerts` emails a printer problem, reminder or test to the chosen venue's `alertEmails`, and sends a copy to ErrorBot. A recovery goes to ErrorBot only. It's rate-limited to 12 per venue per hour.
- `POST /api/installation/room-power`: see [Footprint meter](#footprint-meter).
- `POST /api/installation/network` stores the bridge's once-a-minute network samples (capped `network_samples` collection, 64 MB) and reports to ErrorBot when they show an internet outage of 2+ minutes. Read them with `npm run network -- --venue <id>`; see [MUSEUM.md](../MUSEUM.md#network-log).

Recipients only ever come from `COUNCIL_VENUES`, so the key can't be used to email anyone else. Venues are a JSON array (see `example.env`) and are validated at startup.

Venues are also what installations are tagged with: the staff page picks one from the public
`GET /api/venues` (ids and names only), and meetings, realtime sessions, the footprint meter
(`?venue=`) use its id. Unknown venue ids are dropped from meetings; without `COUNCIL_VENUES`
(local development) any well-formed id is accepted. A venue's `plugs` list the room power plugs
there now, by number; a plug at no venue is refused.

To try alerts locally without Brevo, leave the Brevo key unset: the alert endpoint answers 503. To send a real email to yourself, set a Brevo key and add a venue with your own address.

## Reading production data
The read scripts (`npm run network`, `npm run logs`, …) read whatever database `.env` names. To run one against production instead:

```
npm run prod -- network --venue havremagasinet --since 2h --minutes
npm run prod -- logs --venue havremagasinet --unanswered --since 24h
```

`scripts/prod.mjs` opens an SSH tunnel to the production server, runs the script with that database in place of the dev one, and closes the tunnel afterwards. The server publishes Mongo on its own localhost only, so the tunnel is the only way in, and it needs the server's SSH key.

Nothing about the server is in this repo. It all lives in `server/.env.production.local` (git-ignored), which `prod.mjs` refuses to run without:

```
COUNCIL_PROD_SSH_HOST=<your ~/.ssh/config alias for the server>
COUNCIL_PROD_DB_URL=mongodb://<reader user>:<password>@127.0.0.1:27018/?authSource=<database>&directConnection=true
COUNCIL_PROD_DB_PREFIX=<database, e.g. CouncilOfForest>
```

Use the server's **read-only** user for this product's database, never the app's own: then nothing run this way can change production. Keep the local port off 27017, so a dev Mongo is never mistaken for the tunnel. The server side (the published port and the read-only users) is set up in the private server repo.

## Footprint meter

AI usage is recorded for the footprint meter (`/meter`); see
[FOOTPRINT.md](../FOOTPRINT.md). Room electricity comes from smart
plugs posting `POST /api/installation/room-power` with the installation key. Plug setup: [MUSEUM.md](../MUSEUM.md#room-power-plugs).
`npm run footprint:check` / `footprint:update` keep the EcoLogits table current (needs uv).

## Key Components
- **MeetingManager**: Orchestrates the meeting lifecycle, state, and event handling.
- **AudioSystem**: Manages queuing and generating audio (TTS).
- **SpeakerSelector**: Logic for determining the next speaker.
- **DialogGenerator**: Builds prompts and generates character responses, chair interjections, and summary documents. The conversation provider is configurable (`conversationModel` — the Inworld router, or Mistral's own API with `mistral-direct/`). Both speak the `/chat/completions` format, through the small client in `services/ChatCompletions.ts`.

### Voice loudness
TTS voices come out at different levels, so every newly generated message is brought to one
integrated loudness (`voiceLoudness.targetLufs` in `global-options.json`) with a single gain for
the whole message and a peak limiter — a being's own dynamics, like a closing grunt,
keep their place. Corrections under `skipBelowDb` are left as generated, without a re-encode;
`null` switches it off. Audio already in the database is not changed. The measured level and the
gain are stored on each audio row as `loudness`.

`npm run voices:loudness -- [--lang <code>|all] [--takes 3] [--only id,id]` has every
being say the same lines through its real voice, prints each one's level and the gain it would
get, and saves the takes (as generated and normalized) to listen to. Use it to pick the target
and threshold.

### Stored audio
Clips are stored as mono Opus at 48 kbps (`STORED_OPUS_ARGS` in `AudioUtils.ts`); the providers
send about three times that bitrate. Nobody waits for it: a clip whose volume is adjusted is encoded small in
that same step, and any other is sent and stored as it came, then swapped for a smaller version in
the background, one at a time and at low priority. When that fails the larger clip simply stays.

### Empty generations
A model that returns nothing, or text that post-processing trims away entirely, is retried in one shared place (`completeWithRetry`) for every generation. Each failed attempt is reported to ErrorBot even when a retry rescues it, so a rare provider hiccup is visible rather than silent. Exhausting the attempts throws `EmptyCompletionError`, which is terminal for the meeting — deliberately: a missing chair line is not something to paper over.
