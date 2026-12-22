'use strict';

// These names are used for matching across files. Discard oversized labels
// rather than conflating distinct names that happen to share a prefix.
function nameOf(item) {
  const value=item?.Name?.value;
  return typeof value==='string' && value.length<=256 ? value.trim() : '';
}

function surveyLevels(model) {
  let categories;
  try {
    categories=model.getItemsOfCategories([/^IFCPROJECT$/,/^IFCBUILDINGSTOREY$/]);
  } catch {
    return {project:'',levels:[]};
  }
  function rows(ids,limit) {
    if (!Array.isArray(ids) || !ids.length) return [];
    try {
      const items=model.getItemsData(ids.slice(0,limit),{
        attributes:['Name','Elevation'],attributesDefault:false,
        relationsDefault:{attributes:false,relations:false}
      });
      return Array.isArray(items)?items:[];
    } catch {
      // Missing optional spatial data must not prevent geometry conversion.
      return [];
    }
  }
  const project=nameOf(rows(categories?.IFCPROJECT,1)[0]);
  const levels=[];
  for (const item of rows(categories?.IFCBUILDINGSTOREY,512)) {
    const name=nameOf(item);
    // Fragments replaceStoreyElevation already resolves the placement chain
    // and converts to metres. Ignore implausible unconverted heights.
    const z=item?.Elevation?.value;
    if (!name || !Number.isFinite(z) || Math.abs(z)>2000) continue;
    levels.push([name,Math.round(z*1000)/1000 || 0]);
  }
  levels.sort(([a,x],[b,y])=>x-y || (a<b?-1:a>b?1:0));
  return {project,levels};
}

module.exports={surveyLevels};
