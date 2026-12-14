# LOST-FOUND

Lost and Found Portal built with `Express`, `MySQL`, `WebSocket chat`, and a single-page frontend.

## Live Demo

[Open the Lost & Found Portal](https://lost-found-portal-production-41cded9a.up.railway.app/)

## Features

- User registration and login
- Report lost and found items
- Image uploads for item reports
- Auto-match between lost and found items
- Claim request flow
- Admin panel for users, claims, and moderation
- Notifications and real-time chat for registered users

## Demo video

[Watch the LOST-FOUND walkthrough](assets/demo/lost-found-walkthrough.mp4)

## Tech Stack

- Frontend: HTML, CSS, JavaScript
- Backend: Node.js, Express
- Database: MySQL
- Realtime: WebSocket

## Local Setup

1. Clone the repository:

```bash
git clone https://github.com/sachitsingh20-droid/LOST-FOUND.git
cd LOST-FOUND
```

2. Install dependencies:

```bash
npm install
```

3. Copy `.env.example` to `.env` and set your local MySQL connection values. Generate a unique session secret with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Put that value in `SESSION_SECRET`. The app exits at startup if required environment variables are missing. Never commit `.env`.

4. Create the database with a database administrator, then import the tables as the application user:

```bash
mysql -u your_database_admin -p -e "CREATE DATABASE lost_found_portal"
mysql -u your_database_user -p lost_found_portal < schema.sql
```

Grant the application user access to `lost_found_portal` so it can create and update the app tables. The server connects directly to this database and does not need database-wide administrator credentials.

5. Start the project:

```bash
npm start
```

6. Open in browser:

```text
http://127.0.0.1:3000
```

## Admin setup

Register the account you intend to use as an administrator, then promote it in your local database:

```sql
UPDATE lost_found_portal.users
SET role = 'admin'
WHERE email = 'your-admin-email@example.com';
```

Use the email address for the account you registered. The repository does not include a default admin account or password.

## Deploy on Render

The repository includes a Render Blueprint in `render.yaml`. It creates a demo web service from the `security-privacy-cleanup` branch. Before deploying:

1. Create a private MySQL service and database named `lost_found_portal` in Render. Use a private connection and keep the database in the same region as the web service.
2. Create a Blueprint from this repository and select the cleanup branch. Supply the database host, user, and password when Render prompts for them. Render generates `SESSION_SECRET`.
3. Wait for the `/health` check to pass, then open the `onrender.com` URL shown for the web service.

The Blueprint uses Render's free web tier for a review demo. It can sleep when idle, and uploaded files on that tier are temporary. For persistent uploads, use a paid web service with a persistent disk and set `UPLOADS_DIR` to the disk's mount path. Keep real personal documents out of public demo uploads.

The web app and database need separate services. Review current hosting and storage prices before creating paid services. Render's MySQL option is self-managed, so database upgrades and backups remain your responsibility.

## Free demo deployment on Railway

Railway can host the Node.js app and a MySQL service in the same project. Deploy this repository as a service, add a MySQL database service, then set these app variables using Railway references to the MySQL service named `MySQL`:

```text
NODE_ENV=production
DB_HOST=${{MySQL.MYSQLHOST}}
DB_PORT=${{MySQL.MYSQLPORT}}
DB_USER=${{MySQL.MYSQLUSER}}
DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}
DB_NAME=${{MySQL.MYSQLDATABASE}}
DB_SSL=true
SESSION_SECRET=<a unique random value of at least 32 characters>
```

`DB_SSL=true` enables TLS while accepting Railway MySQL's self-signed certificate without verifying its identity. This keeps traffic encrypted but is less secure than trusting a verified certificate. Generate a public domain for the app service after its health check passes. Free services may sleep while idle, and uploaded item photos use the app's temporary filesystem, so photos can disappear after a restart or redeploy. Keep real personal data out of the demo.

## Important Notes

- `uploads/` stores uploaded item images
- `lost_found_portal_demo_export.sql` contains the database structure without user records or messages
- `node_modules/` is intentionally ignored from Git

## Project Files

- `server.js` - Express server and API routes
- `frontend.js` - frontend app logic
- `lost_and_found_portal.html` - main UI
- `schema.sql` - database schema
- `lost_found_portal_demo_export.sql` - schema-only database export
