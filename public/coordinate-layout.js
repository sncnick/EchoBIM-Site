// Keep labels in scene order as the camera turns. The end of every leader
// moves, but two coincident targets can never push their labels together.
// Return null when the available space calls for the scrollable grid.
export function coordinateSlots(width,top,bottom,cardWidth,heights) {
  const gap=10, left=12, right=width-cardWidth-74;
  const columns=right-left-cardWidth>=120 ? 2 : width-left-cardWidth>=240 ? 1 : 0;
  if(!columns || !heights.length)return null;
  const occupied=Array(columns).fill(-gap);
  heights.forEach((h,i)=>occupied[i%columns]+=h+gap);
  const tallest=Math.max(...occupied);
  if(tallest>bottom-top)return null;
  const y=Array(columns).fill(Math.floor(top+(bottom-top-tallest)/2));
  return heights.map((height,i)=>{
    const lane=i%columns;
    const slot={x:lane?right:left,y:y[lane],edge:lane?right:left+cardWidth};
    y[lane]+=height+gap;
    return slot;
  });
}
