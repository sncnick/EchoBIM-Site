# EchoBIM Site · attribution and third-party notices

## EchoBIM

This web edition adapts EchoBIM's local IFC importer, geometry sharing,
shell processing and CSDI batch reader. It adds a Node.js server, HK1980
placement, a browser viewport, local tile handling and an original procedural
example. The example is synthetic. It does not represent a surveyed location.

[EchoBIM Free Use and No Resale License 1.0](LICENSE) governs the EchoBIM
application code. Keep the complete license and project attribution with
copies. For modified editions, identify the version as unofficial and
include a dated summary of changes. The license permits free use and
modification by individuals and businesses, including paid professional work.
It prohibits resale and charging for access to the software, including
subscriptions. Third-party components remain under their own licenses.

## Runtime packages

The versions below come from the distribution's npm lockfile. Keep the
`licenses/` directory beside this file when distributing the app or its
container image.

| Package | Version | Notices |
| --- | --- | --- |
| @thatopen/fragments | 3.6.2 | [MIT](licenses/thatopen-fragments-LICENSE.md) and [three-mesh-bvh, MIT](licenses/three-mesh-bvh-LICENSE) |
| web-ifc | 0.0.81 | [MPL 2.0](licenses/web-ifc-LICENSE.md) and [upstream C++ components](licenses/web-ifc-build-NOTICES.txt) |
| three | 0.182.0 | [MIT](licenses/three-LICENSE) |
| earcut | 3.2.3 | [ISC](licenses/earcut-LICENSE) |
| flatbuffers | 25.2.10 | [Apache 2.0](licenses/flatbuffers-LICENSE) |
| lru-cache | 11.1.0 | [ISC](licenses/lru-cache-LICENSE) |
| pako | 2.1.0 | [MIT](licenses/pako-LICENSE) and [zlib](licenses/pako-zlib-LICENSE) |
| xxhash-wasm | 1.1.0 | [MIT](licenses/xxhash-wasm-LICENSE.md) |

[Fragments 3.6.2](https://github.com/ThatOpen/engine_fragment/tree/v3.6.2)
bundles code from [three-mesh-bvh 0.9.9](https://github.com/gkjohnson/three-mesh-bvh/tree/v0.9.9).
The web application uses the installed Three.js package for both geometry
processing and rendering.

## Obtain the source for web-ifc

The JavaScript and WebAssembly files in web-ifc 0.0.81 are distributed
unmodified. The corresponding source is freely available from That Open at
[revision 43189a7d65cd6e471d3fb674939dd1844ee46ac6](https://github.com/ThatOpen/engine_web-ifc/tree/43189a7d65cd6e471d3fb674939dd1844ee46ac6).
This revision matches the npm release's `gitHead`. To obtain a local copy
with Git on an internet-connected machine, run the following commands.

```sh
git clone https://github.com/ThatOpen/engine_web-ifc.git
cd engine_web-ifc
git checkout --detach 43189a7d65cd6e471d3fb674939dd1844ee46ac6
git submodule update --init --recursive
```

The [upstream build inventory](licenses/web-ifc-build-NOTICES.txt)
includes the corresponding source links for the C++ dependencies, including
[CDT under MPL 2.0](https://github.com/artem-ogre/CDT/tree/d66c2024ea3d7f06dca22bcbea93a8d5211ef5fb).
Some of the entries cover build and test tools. If you modify covered files,
provide the corresponding source for your version and update these instructions.

## Browser texture decoders

Three.js supplies the browser modules, including OrbitControls, GLTFLoader
and KTX2Loader. The following components ship with its examples directory.

- [Basis Universal](https://github.com/BinomialLLC/basis_universal), Binomial LLC.
  The [transcoder documentation](licenses/basis-README.md) and
  [Apache License 2.0](licenses/basis-LICENSE) accompany both
  `basis_transcoder.js` and `basis_transcoder.wasm`. When copying these
  binaries separately, keep these two notices with the pair.
- [ktx-parse](https://github.com/donmccurdy/ktx-parse), Don McCurdy.
  See the [MIT notice](licenses/ktx-parse-LICENSE).
- [zstddec](https://github.com/donmccurdy/zstddec-wasm/blob/main/LICENSE), Don McCurdy.
  See the [MIT wrapper and BSD decoder notices](licenses/zstddec-LICENSE) and the
  [Zstandard BSD notice](licenses/zstd-LICENSE).

## Node.js and container runtime

A source installation uses the operator's own Node.js runtime. The
`node:24-bookworm-slim` container image supplies Node.js, npm and Debian
components. Use `node --version` inside the image to identify the matching
[Node.js release](https://nodejs.org/dist/). Keep its license and bundled
notices, the npm notices and Debian package copyright files from
`/usr/share/doc/` when redistributing an image. Check the versions actually
packaged when updating the base image.

## Project files and mapping

**© HKSAR Government · Lands Department · CSDI Portal · portal.csdi.gov.hk**

This credit applies to the Lands Department layer when displayed.
See the [3D Visualisation Map tile dataset](https://portal.csdi.gov.hk/csdi-webpage/metadata/landsd_rcd_1671677054006_62261/html)
and [CSDI Portal](https://portal.csdi.gov.hk/) for source information and
applicable terms. The synthetic example contains no government data.

The app license grants no rights over user models, third-party map data
or imagery. Keep the applicable source credit when sharing derived views.
Check the provider's terms before distributing saved tiles or imagery.
Keep private projects, credentials, tile archives and runtime caches out
of release bundles.
