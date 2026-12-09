# Vexor Services panel

The Vexor client panel (the original `index.html` + `assets`) served by a small
Node.js bridge that answers the `/api/*` routes the panel calls.

## What it does

- `public/` is the untouched Vexor panel. The backend only serves it.
- `/api/auth/session`, `/api/auth/login`, `/api/auth/register`,
  `/api/auth/logout` and `/api/auth/redeem` keep the login, register and
  license (KeyAuth) flows working.
- `/api/snapshot`, `/api/refresh`, `/api/avatar` and `/api/health` feed the
  dashboard.

## Configuration

Everything secret lives in environment variables, never in this repository.

| Variable | Meaning |
| --- | --- |
| `PORT` | Port to listen on (default `8080`). |
| `VEXOR_ACCOUNTS_B64` | Base64 of the local `accounts.dat` (accounts allowed to sign in). |
| `VEXOR_OWNER_USERNAMES` | Comma separated names treated as the owner. |
| `VEXOR_OWNER_LICENSE` | JSON with the owner's key license snapshot. |
| `VEXOR_OWNER_PROFILE` | JSON with the owner's Discord profile. |
| `VEXOR_PUBLIC_HOST` | Host shown on the dashboard (default `vexor-services.fadehost.app`). |
| `KEYAUTH_URL`, `KEYAUTH_NAME`, `KEYAUTH_OWNER_ID`, `KEYAUTH_VERSION` | KeyAuth application used for account login and key redemption. |
| `VEXOR_HWID`, `VEXOR_HWID_SECRET` | Hardware id sent to KeyAuth. |

Without `VEXOR_ACCOUNTS_B64` the server falls back to `data/accounts.dat`
(not committed) and to KeyAuth logins only.

## Run locally

```bash
npm start
```

The server listens on `http://127.0.0.1:8080`.

## Notes

- Sessions are kept in memory: a restart signs everyone out.
- New registrations are appended to `data/accounts.dat` when the folder is
  writable.
- The panel talks to KeyAuth over HTTPS for account logins and license keys.
