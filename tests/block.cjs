'use strict';
// Generated STEP for a 4 x 2 x 3 m block. No customer models or site files.
function step({mapped=false, crs='EPSG:2326', x=10, y=22, z=3, scale=.001,
  conversion='837500.25,821345.5,21.75,0.,1.'}={}) {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');",
    "FILE_NAME('box.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    '#1=IFCCARTESIANPOINT((0.,0.,0.));',
    '#2=IFCAXIS2PLACEMENT3D(#1,$,$);',
    '#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,\'Model\',3,1.E-7,#2,$);',
    '#4=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
    '#5=IFCUNITASSIGNMENT((#4));',
    "#6=IFCPROJECT('0000000000000000000001',$,'Local project',$,$,$,$,(#3),#5);",
    '#7=IFCCARTESIANPOINT(('+[x,y,z].map(c=>(c*1000).toFixed(5)).join(',')+'));',
    '#8=IFCAXIS2PLACEMENT3D(#7,$,$);',
    '#9=IFCLOCALPLACEMENT($,#8);',
    '#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4000.,2000.);',
    '#11=IFCDIRECTION((0.,0.,1.));',
    '#12=IFCEXTRUDEDAREASOLID(#10,#2,#11,3000.);',
    "#13=IFCSHAPEREPRESENTATION(#3,'Body','SweptSolid',(#12));",
    '#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));',
    "#15=IFCWALL('0000000000000000000002',$,'Block',$,$,#9,#14,$,.NOTDEFINED.);",
    ...(mapped ? [
      '#20=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#21=IFCPROJECTEDCRS('"+crs+"',$,$,$,$,$,#20);",
      '#22=IFCMAPCONVERSION(#3,#21,'+conversion+','+scale.toFixed(9)+');'
    ] : []),
    'ENDSEC;',
    'END-ISO-10303-21;'
  ].join('\n');
}

module.exports={step};
