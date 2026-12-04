# Deploying the worker (OCI_ARM_1)

Everything for Hearsay on the host is in `~/hearsay`:

| Path | What |
|---|---|
| `app/` | source copy (rsync of this repo, without `.env`, state or `node_modules`) |
| `data/` | worker state: `.state.json` (HCS chain), `.brakes.json` (pending brake claims) |
| `.env` | only the secrets the worker needs (mode 600) |
| `docker-compose.yml` | one container, `hearsay-worker` |

- **Deploy or update:** run `deploy/deploy.sh` from the repo root.
- **Logs:** `ssh OCI_ARM_1 'cd ~/hearsay && docker compose logs -f --tail 50'`
- **Remove everything:** `ssh OCI_ARM_1 'cd ~/hearsay && docker compose down --rmi all && rm -rf ~/hearsay'`
