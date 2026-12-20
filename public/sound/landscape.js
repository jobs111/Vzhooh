// A single, deterministic panorama for the feed and the profile cover.
// Draw once at startup, never in the audio loop. No network or motion.
(() => {
  const [first, ...rest] = document.querySelectorAll('canvas.landscape');
  if (!first) return;
  const g = first.getContext('2d', {alpha:false});
  if (!g) return;
  const W = 1000, H = 245;
  g.scale(first.width / W, first.height / H);
  let seed = 681;
  function rand() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function wash(top, bottom, y = 0) {
    const grad = g.createLinearGradient(0, y, 0, H);
    grad.addColorStop(0, top); grad.addColorStop(1, bottom);
    return grad;
  }
  function circle(x, y, r, fill, stroke) {
    g.beginPath(); g.arc(x,y,r,0,2*Math.PI);
    if (fill) {g.fillStyle = fill; g.fill();}
    if (stroke) {g.strokeStyle = stroke; g.stroke();}
  }
  function line(x,y,u,v) { g.beginPath(); g.moveTo(x,y); g.lineTo(u,v); g.stroke(); }
  g.fillStyle = wash('#8bbdff','#f7fdff');
  g.fillRect(0,0,W,H);
  const haze = g.createRadialGradient(625,123,5,625,123,240);
  haze.addColorStop(0,'#fffbdc99'); haze.addColorStop(1,'#ffffff00');
  g.fillStyle = haze; g.fillRect(0,0,W,H);
  circle(629, 109, 32, '#fffcf0');
  // Narrow banks of clouds
  for (const [x,y,w] of [[368,74,119],[520,106,97],[679,47,73],[941,68,135],[114,53,85],[301,116,103],[865,90,61]]) {
    g.fillStyle = '#ffffff73'; g.beginPath(); g.moveTo(x-w, y);
    for(let i=-1; i<=1; i+=.03) g.lineTo(x+i*w, y-(1-i*i)*w*(.028 + .012*Math.sin(i*17)+rand()*.012));
    g.closePath();g.fill();
  }
  g.lineWidth=1.4; g.strokeStyle='#41659b';
  for (const [x,y,s] of [[534,57,5],[555,48,4],[576,64,3],[175,91,4],[191,82,3]]) {
    g.beginPath();g.moveTo(x-s,y);g.quadraticCurveTo(x-1,y,x,y+s*.55);g.quadraticCurveTo(x+2,y-s*.25,x+s,y-s*.25);g.stroke();
  }
  // Irregular tree silhouettes with branches that widen towards the base.
  function pine(x,y,h) {
    const w=h*(.12+rand()*.075);
    g.beginPath(); g.moveTo(x-.018*h,y);g.lineTo(x,y-h);g.lineTo(x+.018*h,y); g.fill();
    for(let j=0;j<8;j++){
      const d=.12+j*.11, base=y-h*(1-d), a=w*d;
      g.beginPath();g.moveTo(x,base-h*.17);
      for (const sign of [-1,1]) {
        g.lineTo(x+sign*a*(.75+rand()*.45),base+rand()*h*.055);
        g.lineTo(x,base-h*.032);g.lineTo(x,base-h*.17);
      }
      g.fill();
    }
  }
  function ridge(pts,rough,color,trees) {
    const samples = [];
    function section(x,a,u,b,jag) {
      if (u-x<1) {samples.push([x,a]); return;}
      const mid=(x+u)/2, h=(a+b)/2+jag*(rand()-.5);
      section(x,a,mid,h,jag*.6);section(mid,h,u,b,jag*.6);
    }
    for(let j=1;j<pts.length;j++)section(...pts[j-1],...pts[j],rough);
    g.fillStyle=color;g.beginPath();g.moveTo(0,H);
    for(const [x,y] of samples)g.lineTo(x,y);
    g.lineTo(W,H);g.fill();
    if (trees) for(const [x,y] of samples) if(rand()<.35) pine(x,y+1,trees*(.15+rand()*.85));
  }
  ridge([[0,119],[71,105],[146,147],[229,131],[304,162],[395,107],[439,129],[495,102],[551,149],[600,131],[644,152],[715,100],[761,119],[835,157],[888,125],[960,86],[1001,103]],26,wash('#94bafa','#e5f3ff',95));
  ridge([[0,117],[130,166],[226,124],[306,185],[377,142],[459,170],[564,136],[650,178],[716,154],[818,162],[895,133],[1001,152]],16,wash('#6e9ff0','#c7e3ff',108),4);
  ridge([[0,146],[144,139],[272,184],[370,177],[457,133],[521,157],[579,170],[699,213],[858,152],[1001,111]],17,wash('#447fea','#9fcaff',110),6);
  // Radio mast, beacon and concentric waves
  const x=801, y=65;
  g.lineWidth=1.25;
  for(const r of [13,24,37,53,73,97,126])circle(x,y,r,null,'rgba(255,255,255,'+(.99-r*.005)+')');
  g.strokeStyle='#173d87';g.lineWidth=2.1;
  line(x,y,x,y+18); line(x,y+14,x-11,y+102);line(x,y+14,x+11,y+102);
  line(x-9,y+33,x+9,y+33);line(x-6,y+23,x+6,y+23);
  g.lineWidth=1.15;
  for(let i=0;i<5;i++) {
    const a=4+i*1.35,h=y+35+i*12;
    line(x-a,h,x+a+1,h+12);line(x+a,h,x-a-1,h+12);
  }
  circle(x,y,5.1,'#fff');circle(x,y,3.5,'#2351e2');
  ridge([[0,181],[110,175],[256,217],[334,165],[431,198],[524,222],[646,197],[715,176],[784,151],[822,153],[909,172],[1001,147]],10,wash('#336acb','#6a9cf2',148),9);
  ridge([[0,174],[100,165],[234,231],[380,196],[531,249],[685,221],[770,189],[858,198],[1001,148]],10,wash('#2356b6','#447dea',142),14);
  ridge([[0,168],[112,211],[230,218],[303,195],[421,238],[547,254],[748,247],[853,219],[920,188],[1001,185]],10,'#1948aa',23);
  for (const [u,v,h] of [[0,232,110],[32,232,92],[64,226,52],[890,247,55],[915,230,72],[941,221,57],[976,229,108],[1000,207,66]])pine(u,v,h);
  ridge([[0,208],[126,234],[236,252],[790,258],[883,232],[954,208],[1001,215]],7,'#12378e',16);
  // A little printed texture softens the banding in the sky.
  const frame=g.getImageData(0,0,first.width,first.height);
  for(let i=0;i<frame.data.length;i+=4) {
    const n=(rand()-.5)*14;
    frame.data[i]+=n;frame.data[i+1]+=n;frame.data[i+2]+=n;
  }
  g.putImageData(frame,0,0);
  for (const copy of rest) copy.getContext('2d')?.drawImage(first,0,0);
})();
