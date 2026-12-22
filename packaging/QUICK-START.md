# EchoBIM Site · Portable Docker

Extract the **whole ZIP** to a writable folder on the destination computer. Start Docker Desktop with Linux containers or Docker Engine with Compose v2. Use the ARM64 edition on Apple Silicon and the AMD64 edition on Intel or AMD computers. Docker loads the included image locally.

| System | Start |
| --- | --- |
| macOS | Double-click **Start EchoBIM Site.command** or run `sh "Start EchoBIM Site.command"` from the extracted folder. |
| Windows | Double-click **Start EchoBIM Site.cmd** after starting Docker Desktop. |
| Linux | Run `sh "Start EchoBIM Site.command"` from the extracted folder. |

Open [EchoBIM Site](http://127.0.0.1:47381/) on the same computer. To see the current address, run `docker compose port site 4318` in the extracted directory. The host port defaults to 47381. The container listens on port 4318.

If the port is busy, create a plain text file named `.env` beside `compose.yaml` and add `SITE_PORT=47383`. Start the launcher again. Browser layer settings are saved separately for each address. Only the local computer can connect to this service.

## Manual start

Run these commands in the extracted directory with Docker running.

```sh
docker image load -i echobim-site.tar.gz
docker compose up -d --no-build --pull never --wait
docker compose port site 4318
```

Run `docker compose stop` to stop and `docker compose start` to restart. Models, map cache and placements stay in the Docker volume `echobim-site-portable_workspace`. Keep this volume when replacing or updating the application. Different copies of this portable edition on the same Docker host share this workspace unless you set a distinct `COMPOSE_PROJECT_NAME` and `SITE_PORT` in each copy's .env.

## Local data

This package starts with a synthetic example. Import your IFC or Frag files on the destination computer. Put local LandsD archives or tilesets in the **tiles** folder. The app contacts CSDI only when you confirm a tile download. Add `OFFLINE_ONLY=1` to .env before starting to disable that option. Read [README.md](README.md) for viewer controls, storage and supported file formats.
