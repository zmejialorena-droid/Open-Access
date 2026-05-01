# SUPERTV Admin Portal

## Overview

Full-stack IPTV platform management system. Includes a user-facing streaming portal and a complete admin panel.

## Stack

- **Runtime**: Node.js 24 (CommonJS)
- **Framework**: Express 4
- **Database**: SQLite via better-sqlite3 (file: `artifacts/api-server/data/supertv.db`)
- **Auth**: Cookie-based sessions (httpOnly cookies)
- **Monorepo tool**: pnpm workspaces

## Key Credentials (default)

- Super admin username: `ADMIN@ADMIN`
- Super admin password: `850221`

## Routes

| Path | Description |
|------|-------------|
| `/` | User login (enter access code) |
| `/app` | User streaming interface (channels + movies) |
| `/admin` | Admin panel login + dashboard |

## Admin Panel Features

- **Codes** — create/manage access codes with expiration (minutes/hours/days/months/years)
- **Channels** — manage IPTV channels (M3U8 URLs), organized by folders
- **Folders** — create channel categories/folders
- **Movies** — manage VOD content
- **Sub-Admins** — create limited-access admin accounts with credit system
- **Packages** — subscription package definitions
- **Checker** — bulk verify channel/stream URLs

## Key Commands

- `pnpm --filter @workspace/api-server run dev` — start the server
- Database is auto-initialized on first run at `artifacts/api-server/data/supertv.db`

## File Structure

```
artifacts/api-server/
├── server.js          # Main Express server + all API routes
├── db.js              # SQLite schema + initialization + seed
├── data/supertv.db    # SQLite database (auto-created)
└── public/
    ├── index.html     # User login page
    ├── app.html       # User streaming interface
    ├── admin.html     # Admin panel
    ├── assets/logo.png
    ├── css/styles.css
    └── js/admin.js    # Admin panel frontend logic
```
