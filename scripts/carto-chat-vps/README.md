# Worker ChatGPT VPS — carto-pipeline2

```
[lab /lab/carto-pipeline2] → CARTO_CHAT_VPS_URL → worker :3847 → Chrome ChatGPT ouvert
```

## Auto-heal (crash Chrome / X manquant)

Le worker doit se réparer **seul** si Chrome ou Xvfb tombe mid-batch :

1. **Watchdog** (~30s) — heal même si des jobs sont `running` (plus de deadlock zombies).
2. **`ensureBrowserAlive`** — Xvfb `:1` si besoin → spawn Chrome CDP → reconnect Playwright → réinit slots.
3. **Zombies** — jobs `running` sans progrès → cancel + refile (max 2×).
4. **Cron** `ensure-chrome-cdp.sh` toutes les **2 min** (filet OS si le process Node est HS).

```bash
# Une fois sur le VPS (cron filet)
bash /opt/glowup-casting-worker/scripts/carto-chat-vps/install-cron-ensure-cdp.sh

# Déployer driver/worker depuis le Mac
SYNC_TARGET=carto bash scripts/carto-chat-vps/sync-driver.sh
```

## Branchement rapide

### A. Sur le VPS (une fois)

```bash
cd /opt/glowup-casting-worker   # ou ton clone du repo
bash scripts/carto-chat-vps/setup-vps.sh
bash scripts/carto-chat-vps/install-cron-ensure-cdp.sh
```

Puis **Chrome + login** (VNC) — ou laisse l’auto-spawn (Xvfb) si les cookies `/opt/chatgpt-profile` sont déjà là :

```bash
# Manu si besoin
export DISPLAY=:1; unset XAUTHORITY
chromium-browser \
  --remote-debugging-port=9222 \
  --user-data-dir=/opt/chatgpt-profile \
  --no-first-run --disable-dev-shm-usage \
  https://chatgpt.com/
```

Laisse Chrome ouvert. Vérif sur le VPS :

```bash
curl -s http://127.0.0.1:3847/health \
  -H "Authorization: Bearer $CARTO_CHAT_VPS_SECRET"
# → loggedIn: true, slots.total > 0
```

### B. Sur ton Mac (dev)

1. Secret déjà dans `.env.local` (`CARTO_CHAT_VPS_SECRET`)
2. Tunnel :

```bash
CARTO_CHAT_VPS_SSH=user@TON_VPS bash scripts/carto-chat-vps/tunnel.sh
```

3. Redémarre `pnpm dev`
4. Ouvre `/lab/carto-pipeline2` → Générer

### C. Prod (Vercel) — HTTPS public

1. **DNS** (chez ton registrar / Cloudflare) :
   ```
   A  carto-chat.glowupagence.fr  →  IP Contabo (ex. 169.58.229.98)
   ```

2. **Sur le VPS** (une fois) :
   ```bash
   cd /opt/glowup-casting-worker   # ou chemin du repo
   bash scripts/carto-chat-vps/expose-prod.sh
   ```
   → installe Caddy, TLS Let's Encrypt, reverse proxy vers `127.0.0.1:3847`.

3. **Vercel** (Project → Settings → Environment Variables) :
   ```
   CARTO_CHAT_VPS_URL=https://carto-chat.glowupagence.fr
   CARTO_CHAT_VPS_SECRET=<même secret que scripts/carto-chat-vps/.env sur le VPS>
   ```
   Redeploy.

4. **Test** :
   ```bash
   curl -s https://carto-chat.glowupagence.fr/health \
     -H "Authorization: Bearer $CARTO_CHAT_VPS_SECRET"
   ```

Le worker reste bind `127.0.0.1` (pas exposé brut). Auth = Bearer obligatoire.  
Lab `/lab/carto-pipeline2` sur `app.glowupagence.fr` parle alors directement au Contabo.

## Endpoints

| Method | Path | Auth |
|--------|------|------|
| GET | `/health` | — |
| POST | `/ask` | `Bearer SECRET` |
| POST | `/read-last` | `Bearer SECRET` |

## Notes

- Une requête à la fois.
- Attente UI « Réponse terminée ».
- **Auto-heal CDP** : si Chrome meurt, le worker respawn Chromium + reconnect
  (`/health`, watchdog 45s, `POST /ensure-cdp`). Si `loggedIn:false` après
  respawn → session OpenAI expirée : relog **une fois** via VNC.
- Cron optionnel : `*/5 * * * * bash /opt/.../ensure-chrome-cdp.sh`
