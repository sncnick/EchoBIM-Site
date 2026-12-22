// The slider can add a single tile to a site with hundreds of neighbours.
// Reserve a little space for that growth. Reuse resident images until their
// estimated area exceeds the shared 64 megapixel target, then resize only
// enough of the largest ones to make room for the new tiles.
export function detailPlan(wanted,resident,demo=false) {
  const budget=64*1024**2;
  const maxSide=demo?0:Math.max(1,Math.floor(Math.sqrt(budget*.9/Math.max(1,wanted.length))));
  const keep=new Set(),queue=[],large=[];
  let cost=0;
  for (const entry of wanted) {
    const current=resident.get(entry.tile);
    keep.add(entry.tile);
    if (!current) queue.push(entry);
    else if (current.maxSide>maxSide) large.push(entry);
    cost+=(current?.maxSide??maxSide)**2;
  }
  const release=Array.from(resident.keys()).filter(tile=>!keep.has(tile));
  if (cost>budget) {
    large.sort((a,b)=>resident.get(b.tile).maxSide-resident.get(a.tile).maxSide);
    const resize=[];
    for (const entry of large) {
      if (cost<=budget) break;
      cost-=resident.get(entry.tile).maxSide**2-maxSide**2;
      resize.push(entry);
    }
    return {release,queue:resize.concat(queue),maxSide};
  }
  return {release,queue,maxSide};
}

// Read only the image header. Decoding the full-size texture first, even
// briefly, can exhaust browser memory when opening a dense survey.
function dimensions(bytes,mime) {
  const v=new DataView(bytes);
  if(mime==='image/png') {
    if(v.byteLength>=24 && v.getUint32(0)===0x89504e47 && v.getUint32(4)===0x0d0a1a0a &&
       v.getUint32(8)===13 && v.getUint32(12)===0x49484452) {
      return [v.getUint32(16),v.getUint32(20)];
    }
    return;
  }
  if(v.byteLength<4 || v.getUint16(0)!==0xffd8) return;
  // Skip JPEG metadata and tables to the first baseline or progressive
  // frame. Never interpret the entropy-coded scan as a marker sequence.
  let i=2;
  while(i+4<=v.byteLength && v.getUint8(i++)===0xff) {
    while(i<v.byteLength && v.getUint8(i)===0xff) i++;
    if(i+3>v.byteLength) return;
    const marker=v.getUint8(i++);
    if(marker===0xda || marker===0xd9) return;
    const size=v.getUint16(i);
    if(size<2 || i+size>v.byteLength) return;
    if(marker>=0xc0 && marker<=0xc2 && size>=8) return [v.getUint16(i+5),v.getUint16(i+3)];
    i+=size;
  }
}

export function textureBudgetPlugin(parser,maxSide) {
  const limit=Math.floor(maxSide);
  return {
    name:'EchoBIMTextureBudget',
    loadTexture(index) {
      if(!Number.isFinite(limit) || limit<1 || !parser.textureLoader.isImageBitmapLoader) return null;
      const source=parser.json.textures[index].source;
      const image=parser.json.images?.[source];
      if(!Number.isInteger(image?.bufferView) ||
         !['image/jpeg','image/png'].includes(image.mimeType)) return null;

      // Keep Three's sampler, colour space, shared source, UV transform
      // and bitmap lifetime handling. Only replace the bitmap decoder.
      return parser.loadTextureImage(index,source,{
        isImageBitmapLoader:true,
        async load(url,onLoad,onProgress,onError) {
          try {
            const bytes=await parser.getDependency('bufferView',image.bufferView);
            const [w,h]=dimensions(bytes,image.mimeType)||[];
            const scale=limit/Math.max(w,h);
            if(w>0 && h>0 && scale<1) {
              const bitmap=await createImageBitmap(new Blob([bytes],{type:image.mimeType}),{
                colorSpaceConversion:'none',premultiplyAlpha:'none',
                resizeWidth:Math.max(1,Math.round(w*scale)),
                resizeHeight:Math.max(1,Math.round(h*scale)),
                resizeQuality:'medium'
              });
              return onLoad(bitmap);
            }
          } catch {
            // Some browsers support ImageBitmap but reject resize options.
          }
          parser.textureLoader.load(url,onLoad,onProgress,onError);
        }
      });
    }
  };
}
