# <img src="public/echo-128.png" alt="" width="48" align="center"> EchoBIM Site

Open local IFC and compressed Frag files, check their Hong Kong 1980 Grid placement and view them with the corresponding Lands Department 3D mesh. EchoBIM Site runs independently of the Godot desktop app.

## Quick start with Node.js

Install [Node.js](https://nodejs.org/) with npm and use a WebGL 2 browser. Node.js 24 is recommended. The minimum version is 22.14. Docker is optional.

```sh
git clone https://github.com/sncnick/EchoBIM-Site.git
cd EchoBIM-Site
npm start
```

Open [http://127.0.0.1:47382/](http://127.0.0.1:47382/). Keep the terminal open and press **Ctrl+C** to stop. For subsequent runs, use `npm start` in the same folder.

**Prefer to double-click?** [Download the source ZIP](https://github.com/sncnick/EchoBIM-Site/archive/refs/heads/main.zip), extract it to a writable, non-synced folder, then double-click **Quick Start.command** on macOS or **Quick Start.cmd** on Windows. These launchers open the browser for you. If macOS cannot run the extracted launcher, open Terminal in that folder and run `npm start`.

The first run installs the locked dependencies from npm if needed. Later runs reuse them. To prepare for offline use, run `npm ci --ignore-scripts --no-audit --no-fund` once while online. Set `OFFLINE_ONLY=1` in the environment to disable map downloads. No account, model upload service or map key is needed to explore the synthetic example.

**Try it** — Import IFC or Frag files, review **Coordinates**, then choose **Download missing tiles** for LandsD coverage. Only this explicit map action sends the geographic request to CSDI and retrieves tiles. Your model files stay on this computer.

Node stores the library and cache under `data/`. Docker keeps a separate volume. Switching between them does not copy projects. Browser preferences belong to the address and port. If port 47382 is busy, use `PORT=47383 npm start` on macOS or Linux, or set `$env:PORT = '47383'` in Windows PowerShell before running `npm start`.

See [the project license](LICENSE) and [third-party notices](THIRD_PARTY.md) before sharing or modifying this application.

![EchoBIM Site with the built-in synthetic Harbour Towers example](docs/echo-site.png)

## Optional Docker setup

New installations open at [http://127.0.0.1:47381](http://127.0.0.1:47381). The host port is configurable with `SITE_PORT` in .env. Existing installations can keep `SITE_PORT=4318` to preserve their browser workspace. Run `docker compose port site 4318` to display the actual address. Docker always uses 4318 inside the container.

For a prebuilt **Portable** ZIP, follow its included Quick start. It runs as a separate Compose project with its own workspace. For a source build, double-click **Start EchoBIM Site.command** on macOS or run these commands from your checkout.

```sh
npm ci --ignore-scripts --no-audit --no-fund
docker compose up -d --build --wait
```

The Dockerfile copies the installed JS and WASM dependencies into the image, validates the dependency tree and uses no network in build steps. To rebuild offline, keep `node_modules/` and the Node 24 Bookworm slim base image locally. No project files are needed for installation.

To create the two portable distributions, run `node packaging/portable.cjs arm64` and `node packaging/portable.cjs amd64` from this directory with Buildx, gzip and zip installed. Each command builds one Linux image, tests the image offline and writes its own ZIP under dist. Building for a second platform may require downloading the matching Node base image. The portable archives contain no workspace, .env file or private tiles.

**Offline Apple Silicon bundle.** Unzip into a local, non-synced directory. With Docker Desktop running, the launcher loads the included image on Apple Silicon. The manual equivalent is below. This avoids registry access.

```sh
shasum -a 256 -c SHA256SUMS
docker image load -i echobim-site-arm64.tar.gz
mkdir -p tiles empty
docker compose up -d --no-build --wait
```

Stop with `docker compose down`. Projects, converted models and maps remain in the local Docker volume `echobim-site_workspace`. Do not use `down -v` if you want to keep them. Restart with `docker compose up -d --no-build --wait`. The service is published only on the IPv4 loopback interface. Keep the local port binding. This is a single-user local application with no password or public network access controls. Other processes on this computer may be able to read its data. Use a private local account and storage.

## Use the viewer

1. **Import models** accepts multiple IFC and Frag files at once. Drop files on the canvas to add them to the scene. The first import replaces the example. Identical files reuse a single layer. The initial Harbour Towers model and surroundings are generated illustrations. They contain no survey measurements.
2. Check **Coordinates**. The anchor is the centre of the model footprint at the lowest model elevation, in metres. It can differ from the IFC project origin. The placement uses the IFC map conversion, units and axis direction when available, or recognizes plausible HK1980 world coordinates. A positive angle rotates the model counterclockwise from grid east. The renderer keeps large coordinates out of GPU vertex buffers.
3. For a missing or inconsistent reference, use **Edit**. Enter easting, northing, base elevation in mPD and rotation. A draft WGS84 declaration can conflict with an apparent HK1980 site position. Review any suggested coordinates against the site survey before applying. A manual change is stored with the local project. It does not change the original IFC or the exported Frag. An old Frag missing CRS metadata may require the original IFC for verification.
4. The default map area encloses all placed models, including hidden layers. It doubles each horizontal dimension of every rotated footprint before taking their combined extent. Select 1× through 4× to adjust it. **Extent** toggles its outline. Changes, reopening a file and the circular reload icon search local files only. The grid and the model and terrain layers have independent visibility controls. Use the opacity sliders to inspect geometry under the survey surface.
5. **Download missing tiles** shows the requested grid limits. Only confirming **Download tiles** requests CSDI data. The app submits an HK1980 rectangle to the CSDI sheet index, then requests public ZIP directories and relevant byte ranges from LandsD. Providers receive normal connection information including the IP address, range and requested sheet identifiers. These reveal location. No IFC, Frag, elevation, model ID, project name or API credentials are sent. Requests use the public tile service without a Cesium account. The app checks the active archive revision, reuses matching cached entries and retries transient interruptions. After an interruption, use the same button again. Successful entries remain local. A missing local sheet may be undetectable until an online catalogue query. The partial coverage notice reflects known missing entries.
6. Select a model name in **Layers** to centre the view and its spotlight, inspect its own HK1980 placement and use **Save Frag** to export that file. The top menu and **Add models** bring cached files into the current scene. **Open alone** replaces the scene with one file.

### Import troubleshooting

If an older Safari tab reports “Access is limited to the local app” during import, start version 0.3.1 or later and reload the page before selecting the files again. The updated page preserves its origin on local uploads and map requests. Keep the browser on the address printed by the launcher.

For a mixed batch, **Details** lists failed and skipped files by reason. Valid files stay open. A local access rejection stops the rest of the batch. After resolving the issue, retry only the remaining files.

### Checking elevation and alignment

Select a layer, then press **Coordinates** beside the camera control. The target marks the centre of the model's horizontal bounds at its lowest elevation. This is the same point used by **Coordinates → Edit**. The dashed leader and arrows follow the active layer in perspective and orthographic views.

To compare models, open the arrow next to **Coordinates** and select **Choose…**. Check individual files, Shift-click a range or select a group, then press **Show labels**. You can also use **Layers → Manage → Compare coordinates**. **All visible** follows every visible layer, including newly added ones. **Active** returns to a single model. Hidden layers and groups keep their selection and recover their labels when shown again.

Labels stay in scene order and use the same colour as their markers. Point at a label or use Tab to trace its base centre, even when several centres coincide. An outlined number indicates a centre outside the view. Scroll over the cards to see more models when space is tight. On narrow screens the list docks below the model.

Use the field buttons to choose any combination of readouts. **All fields** restores all three. The browser remembers the selection.

- **Revit / IFC source** gives X, Y and Z in metres. A unique, explicitly identified project base point takes precedence, followed by a unique building frame, site frame and finally the exported XYZ axes. The heading identifies the frame used. **Revit · IFC export** means that the file identifies Revit as the authoring application. The exporter may already have applied shared coordinates and rotation.
- **HK1980 grid** gives the current easting and northing in metres and height in mPD. **Preview** denotes an unconfirmed shared grid. **Unplaced** means there is no active HK1980 position.
- **Model rotation** shows the direction of the source X axis counterclockwise from grid east. In the active view, X is orange and the green N arrow indicates grid north. In comparison mode each X arrow matches its label. The signed change (Δ) compares each model's current placement with its own imported placement, wrapped to a half turn. Where available the active view also shows true north measured clockwise from exported IFC +Y. Orbiting the camera leaves these values unchanged.

The viewer reads exported IFC and Frag data. A missing Revit project base point cannot be reconstructed from the mesh. **Set Revit reference** accepts the known Revit XYZ of the same base centre and the direction of the Revit X axis. This override is local to this browser and file. It leaves geometry, map placement and exported files unchanged. **Use file** clears the override.

Older caches recover the exported coordinates from the first valid mesh transform on demand and store a local index. Reimporting the original IFC can restore placement information omitted by earlier Frag conversions. New IFC conversions retain the detected source frame in Frag metadata for subsequent imports.

**Lowest point** is the bottom of the visible indexed geometry. A basement, pile or buried slab can put it well below ground. Expand **IFC levels** for the source storey schedule in metres, including the ground floor when identified. These are file references. Manual placement moves the mesh without editing those source values. For older cached files the first open computes a separate survey index locally. It preserves model IDs, original Frag files and manual world positions.

An **≈** beside a layer means **Shared grid preview**. Some files contain world coordinates in the HK grid but declare a conflicting draft CRS with no map displacement. A preview requires an independently positioned HK1980 layer, matching project names, overlapping footprints and the same storey schedule with at least three distinct elevations including a zero mPD level. Each file keeps its own horizontal and vertical offsets. Previewing, reopening and loading local maps do not confirm the draft. Use **Coordinates → Edit** to verify and apply a placement. With no matching reference the draft opens separately until positioned.

Use **LandsD tiles → Align** to preview east, north and height adjustments in metres. Negative height lowers the map. **Apply** saves the adjustment with the browser workspace. **Cancel** reverts the preview. **Reset to zero** followed by **Apply** restores the map's original position. This display adjustment leaves model placement, Frag export and the map request area unchanged. Larger offsets may expose missing coverage along an edge. Verify alignment against project control points before relying on it.

### Model groups

Choose **New group**. Drag a model name to a folder or use its **•••** menu to pick a group. The folder eye hides or restores members without changing their own visibility. Opacity multiplies across the two controls. A 50% model in a 60% group appears at 30%. Ungrouping keeps the models.

The browser stores the current model list, grouping, active model, visibility, opacity, spotlight settings and coverage in local storage. Files and confirmed placements stay on the local server. The first placed layer defines the shared rendering origin. East, elevation and north differences are applied as X, Y and negative Z offsets, with each file’s own rotation. Unplaced files appear separately when selected. Use **Edit** to align them before combining. Model switches and layer operations do not request more tiles. Adding or removing files, applying placement changes and changing the coverage refresh the shared map locally.

### Select and manage multiple models

Open **Layers → Manage** for the current scene. Choose **Local library** to include files outside the scene, or open it directly with **Select models** in the top model menu. Each tab keeps its own selection while the manager is open.

- Click names or checkboxes, Shift-click a range, or use the folder menu **••• → Select group**. Search by model or group name. Filters include visibility, scene membership and source file type.
- **Select matches**, **Invert** and **⌘A / Ctrl+A** act on filtered rows. In the search field the shortcut selects text. Earlier choices outside the filter remain selected. Review the count or use **Clear selection** to reset the whole tab.
- **Add to scene** loads the selected library models together and skips already open files. **Download Frag** streams one ZIP of individual cached Frag files with distinct names. Viewer placement changes, folders and tiles stay outside the archive.
- **In scene → Remove** keeps library files. An empty scene stays empty on reload. **Local library → Delete** permanently removes the selected records, cached Frag files, geometry and saved placements from the local server after confirmation. This affects all tabs sharing the library. Original files on your computer and LandsD tiles are preserved.

Click any **Site setup** section heading to expand or collapse it. The double chevron in the sidebar header toggles all sections. The browser remembers these preferences across reloads.

### Model spotlights

Every visible model with a grid position has its own colour spotlight on the LandsD mesh. Overlapping circles keep the strongest colour contribution at each point. A layer or folder with its eye turned off or opacity at zero also hides its circles. Showing the folder restores only its enabled members.

Select a model name in **Layers**. In **Spotlight**, adjust **Size** from 25% to 300% of the automatic radius for that model. The readout shows the outer radius in metres. The reset button returns the size to 100%. The **Main body** and **Whole model** options also apply to the selected model alone. Use **Fit all layers** to see the full site. **F** fits the selected model. These controls keep the original survey placement and map coverage. A large circle can extend beyond the available map.

Drag to orbit, Shift-drag or right-drag to pan, and scroll or pinch to zoom. **F** fits the model, **I** returns to an isometric angle, **T** looks down with north up and **N** looks north. The compass also opens the top view. **?** opens help. The scale bar is approximate at the camera target in perspective mode.

## Local files and networking

Docker stores generated files under `/data` in its own local volume, outside Desktop and synced folders. The standalone Node server uses a separate adjacent `data/` folder. To copy a backup out of Docker, choose a private destination and run `docker compose cp site:/data/. /path/to/backup` while no import is running. The **Save Frag** action also works directly in the browser.

| Location | Purpose |
| --- | --- |
| `data/models/` | Local Frag, compact shared geometry, manifest and conversion receipts |
| `data/projects/` | Model names and placement overrides, indexed by file content and converter version |
| `data/maps/` | Verified map sheets, self-contained browser GLBs and derived overview geometry |
| `tiles/` | Optional read-only user map source, including ZIP files or unpacked tilesets |
| `empty/` | Placeholder for the optional desktop cache mount |
| `.env` | Machine-local settings, excluded from all bundles and Docker builds |

No project data or maps are included in the distribution. Keep the working directory outside cloud-synced folders. The app itself has no cloud upload, analytics or CDN. Browser resources and WASM come from the loopback server. New uploads stream through a temporary file removed after conversion. The desktop cache, if mounted, is read-only. The original model remains untouched. If clearing cached data, stop the service first and back up any placements or models you wish to retain. Removing only data/maps frees generated map files. Keep the original tiles available to regenerate those files.

For **Node.js**, pass `PORT`, `DATA_DIR`, `TILE_DIR`, `NATIVE_CACHE` and `OFFLINE_ONLY` as environment variables. The launcher listens on IPv4 loopback and does not read the Docker .env file.

For **Docker**, the optional .env file beside compose.yaml accepts the following settings. Run `docker compose up -d --no-build --wait` after changing it.

```dotenv
SITE_PORT=47381
OFFLINE_ONLY=1
NATIVE_TILE_DIR="/absolute/path/to/csdi-batch-v1"
```

Omit OFFLINE_ONLY or set it to 0 to allow manual tile downloads. Omit NATIVE_TILE_DIR if you have no EchoBIM desktop cache. A typical path on macOS is under ~/Library/Application Support/Godot/app_userdata/EchoBIM/csdi-batch-v1. Use an existing absolute path. The packaged launcher also works without this optional cache.

Local tile discovery checks the root and two nested folder levels. Place tileset.json and its referenced assets together, or supply a LandsD/EchoBIM ZIP with that index at its root or in one wrapper folder. The importer handles stored/deflate ZIP and ZIP64, ECEF transforms, box and sphere bounds, GLB v2 and B3DM v1 with embedded textures. External asset links are rejected. These are georeferenced 3D map tiles. A standalone GLB with no spatial index is insufficient. LandsD meshes use mPD. EchoBIM exports flagged as ellipsoidal use a local height approximation. Confirm critical elevations, survey origin, rotation and scale with independent project control points.

## Performance and limits

The server converts IFC in a separate Node process and stores a standard compressed Frag. The browser uses local shared mesh buffers derived from that Frag. Reimporting identical bytes bypasses conversion while a valid cache exists. The supported input is up to 512 MiB per file, with limits of 1.5 GiB uncompressed Frag, 100,000 elements with geometry, 5 million triangles and 15 minutes per conversion. One import and one map operation can run concurrently.

The colour spotlight of each placed model uses its own centre and north rotation. **Main body** uses the centre of a dominant building solid when one accounts for over half the estimated mesh volume. This handles site models with a building represented by one proxy and hundreds of small landscape objects. Otherwise the viewer uses the main cluster of elements and adjoining geometry. This is a visual estimate. Choose **Whole model** to include every visible indexed mesh in the file. The browser remembers this choice per layer in the workspace. Switching modes uses local tiles and leaves HK1980 placement and coverage unchanged. **Fit all layers** includes distant objects. At 100%, the full-colour radius is half the horizontal diagonal. A soft transition to grey extends another 10% (at least 0.5 m). Coverage controls the rectangular map extent independently and can crop the circle. Pan, zoom, orbit and projection changes keep the same tile set and world-space mask. The source label identifies the tile index used for this view. **App cache** means the mounted desktop cache, **Web cache** means the local web cache, **Local files** means the tiles folder and **CSDI batch** means an explicit catalogue query that may reuse cached data.

For maps over 160 tiles, a simplified mesh supplies grey context where available. The browser reads detailed tiles that intersect any loaded model’s circle and tiles without usable overview geometry. The viewer shares overlapping detail between layers and retains it when a layer is hidden. Resizing previews the new colour mask immediately and updates the local detail queue once the slider settles. No spotlight adjustment contacts CSDI. On supporting browsers, embedded JPEG/PNG textures are resized at decode time using a shared target of 64 megapixels assuming one image per tile. This is a sizing target, not a memory limit. Dense geometry, multiple images and unsupported image formats or decoders can require more memory. Missing survey coverage stays empty. The viewer does not edit BIM geometry or certify survey placement.

## Development

The optional browser regression test runs with `python3 tests/webkit_import.py` when Python Playwright and its WebKit browser are installed. It starts a temporary loopback server in offline mode and tests synthetic IFC uploads, an exported Frag, local tile lookup and the batch report. This covers how WebKit generates the Origin header from the page’s referrer policy.

Run `python3 tests/webkit_compare.py` for multi-model selection, close base centres, height and rotation, label overlap, visibility, reload and narrow viewports. `python3 tests/webkit_coordinates.py` covers a single model and manual references. `python3 tests/webkit_batch.py` covers scene and library operations. Each uses a separate temporary workspace.

After installing dependencies, run `npm test` for synthetic IFC round trips, grid transforms, HTTP import and local access checks, mocked CSDI range requests, placement, archive checks and cache repair. The tests need a temporary loopback port. They do not contact the public mapping service.

See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY.md). EchoBIM application code is available under the EchoBIM Free Use and No Resale License 1.0. Keep external map data and private projects outside release bundles.

© HKSAR Government · Lands Department · CSDI Portal · portal.csdi.gov.hk
