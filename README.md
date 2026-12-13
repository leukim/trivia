# Quiz Night

A lightweight web app for running live trivia and pub quiz sessions. The host manages questions and scoring from a browser; players join from their phones using a session link or QR code.

## Requirements

- Node.js 22 or newer (uses Node's built-in SQLite support)
- An admin password

## Run locally

```sh
npm install
ADMIN_PASSWORD="choose-a-password" npm start
```

Open [http://localhost:3000](http://localhost:3000) to sign in and create a session. The default database is stored at `data/trivia.sqlite` and is created automatically.

Optional environment variables:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ADMIN_PASSWORD` | required | Password for the host console |
| `COOKIE_SECRET` | `ADMIN_PASSWORD` | Secret used to sign the admin login cookie |
| `DATABASE_PATH` | `data/trivia.sqlite` | SQLite database file |
| `PUBLIC_URL` | request URL | Public origin used to build QR-code links, e.g. `https://quiz.example.com` |
| `NODE_ENV` | — | Set to `production` to mark the admin cookie Secure (serve over HTTPS) |

For a deployed server, set `PUBLIC_URL` to the externally reachable HTTPS origin so the QR code points to the right address. Use a strong `COOKIE_SECRET` in production.

## Host a quiz

1. Sign in with `ADMIN_PASSWORD` and create a session. Configure the question timer and score visibility as needed.
2. Open the presentation screen in a new tab to show the join QR code on a shared display. It switches to the active question and shows who buzzed in; between questions it returns to the join QR code.
3. Players scan the QR code or enter the session code, then join with their name.
4. Enter a question and its point value, then start the round. The first player to buzz appears in the host console.
5. Mark the answer correct to award points, or incorrect to reopen the buzzer for another player. Skip is available only if nobody buzzed in.
6. End the session to show final standings and a question/buzz recap to players.

To preload questions, upload a CSV from the session's question bank. Include a header row with `question,points` (Catalan `pregunta,punts` is also accepted). Points are optional and default to 10. Each imported question appears in the queue; select **Inicia** when you want to use it. The session page includes a blank CSV template.

```csv
question,points
"What is the capital of Catalonia?",10
"Which planet is known as the Red Planet?",5
```

Timer values are set in seconds (5–600). Session changes, participants, questions, buzzes, and scores are persisted in SQLite. Live updates are delivered over Socket.IO. Admin login expires after 12 hours.

## Development

```sh
npm run dev
npm test
```
