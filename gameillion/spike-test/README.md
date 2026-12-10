# Cross-project rewrite + cookie spike (throwaway)

Two tiny projects. Neither touches the Gameillion game or its repo. Delete both when done.

- `backend-spike/`  stands in for the future billing backend (4 test endpoints, no Stripe/Redis/Resend).
- `front-spike/`    stands in for the game project: one test page + one rewrite `/api/*` -> backend.

## Steps (about 30 minutes)
1. Create a NEW private repo (or use `vercel` CLI) for each folder. Do not use the Gameillion repo.
2. Deploy `backend-spike` as its own Vercel project (name e.g. `gameillion-spike-backend`).
   - Settings > Deployment Protection: set Production to public ("Disabled"/no Vercel Authentication).
   - Open `https://<its-host>/api/spike/read` in a private window. You must see JSON, not a Vercel login page.
3. Edit `front-spike/vercel.json`: replace `REPLACE-WITH-BACKEND-SPIKE-HOST` with the backend host
   (no https://, e.g. `gameillion-spike-backend.vercel.app`).
4. Deploy `front-spike` as its own project (e.g. `gameillion-spike-front`), Production deployment.
   Use the production `*.vercel.app` URL (preview URLs may be behind Vercel login).
5. Open the front URL, press **Run all tests**, then **Test redirect**, then **Re-check cookie only**.
6. Repeat on: desktop Chrome, Firefox, and iPhone Safari. Optionally Android Chrome.
7. Next day, open the front page and press **Re-check cookie only** again (cookie lifetime check).
8. Paste the "report" box text from each browser back to Claude.

## What counts as success
All tests 1-9 PASS, the redirect lands on the front domain with `?redirected=1`, and the cookie is
still present the next day. Any FAIL = we use the fallback (put `api/` inside the game's own Vercel
project, or serve the backend on `api.gameillion.com`).
