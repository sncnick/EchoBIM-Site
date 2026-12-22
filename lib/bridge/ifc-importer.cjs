// Use the same IFC policy for new imports and edited IFC → FRAG exports.
const path = require('node:path');

function createImporter(FRAGS) {
  const importer = new FRAGS.IfcImporter();
  importer.wasm = {absolute:true, path:path.dirname(require.resolve('web-ifc/web-ifc-node.wasm')) + path.sep};
  // Share the web-ifc parse between geometry and property extraction.
  importer.parseOnce = true;
  // Keep the survey datum even when the IfcSite placement is local.
  importer.replaceSiteElevation = false;
  importer.includeMepConnectivity = true;
  importer.includeMaterialProperties = true;
  importer.includeMaterialProfileDefinitions = true;
  importer.includeImportSettings = true;
  return importer;
}

module.exports = {createImporter, processIfc:require('./shell-faces.cjs')};
