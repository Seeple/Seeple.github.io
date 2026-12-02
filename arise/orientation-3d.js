/* Quaternion pose controls and a projected 3D parallel gripper.
 * Quaternion order: [x,y,z,w]; rotations are radians about view/world axes.
 * Geometry is illustrative, never a recovered measurement from video.
 */
(function(global){
  'use strict';
  const identity=()=>[0,0,0,1];
  const normalize=q=>{
    if(!Array.isArray(q)||q.length!==4||!q.every(Number.isFinite))throw TypeError('A finite quaternion is required.');
    const n=Math.hypot(...q);if(n<1e-12)throw RangeError('Quaternion cannot be zero.');
    return q.map(v=>v/n);
  };
  const multiply=(a,b)=>normalize([
    a[3]*b[0]+a[0]*b[3]+a[1]*b[2]-a[2]*b[1],
    a[3]*b[1]-a[0]*b[2]+a[1]*b[3]+a[2]*b[0],
    a[3]*b[2]+a[0]*b[1]-a[1]*b[0]+a[2]*b[3],
    a[3]*b[3]-a[0]*b[0]-a[1]*b[1]-a[2]*b[2]
  ]);
  function axisAngle(axis,angle){
    if(!Number.isFinite(angle))throw TypeError('Rotation must be finite.');
    let v=typeof axis==='string'?({x:[1,0,0],y:[0,1,0],z:[0,0,1]})[axis]:axis;
    if(!Array.isArray(v)||v.length!==3||!v.every(Number.isFinite)||Math.hypot(...v)<1e-12)throw TypeError('Choose X, Y or Z.');
    const n=Math.hypot(...v),s=Math.sin(angle/2)/n;return [...v.map(x=>x*s),Math.cos(angle/2)];
  }
  const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
  const angleBetween=(a,b)=>2*Math.acos(Math.min(1,Math.abs(dot(normalize(a),normalize(b)))));
  function slerp(a,b,t){
    a=normalize(a);b=normalize(b);let d=dot(a,b);if(d<0){b=b.map(v=>-v);d=-d;}
    t=Math.max(0,Math.min(1,t));
    if(d>.9995)return normalize(a.map((v,i)=>v+t*(b[i]-v)));
    const theta=Math.acos(Math.min(1,d)),s=Math.sin(theta);
    return normalize(a.map((v,i)=>(Math.sin((1-t)*theta)*v+Math.sin(t*theta)*b[i])/s));
  }
  function rotateVector(q,v){
    const [x,y,z,w]=normalize(q),[a,b,c]=v;
    const tx=2*(y*c-z*b),ty=2*(z*a-x*c),tz=2*(x*b-y*a);
    return [a+w*tx+y*tz-z*ty,b+w*ty+z*tx-x*tz,c+w*tz+x*ty-y*tx];
  }
  // Oblique orthographic view exposes depth while preserving the image plane.
  const project=v=>[v[0]+.42*v[2],v[1]-.3*v[2]];
  const depth=v=>v[2]-.42*v[0]+.3*v[1];
  const fmt=n=>Number(n.toFixed(3));
  const AXES={x:'#b24f43',y:'#48836b',z:'#4e73ad'};
  function axesSVG({x=0,y=0,orientation=identity(),scale=1,length=32,labels=false}={}){
    const paths=Object.entries(AXES).map(([axis,color],i)=>{
      const v=[0,0,0];v[i]=length;const p=project(rotateVector(orientation,v));
      const n=Math.hypot(...p),ux=n?p[0]/n:0,uy=n?p[1]/n:0;
      return `<g data-axis="${axis}" stroke="${color}" fill="${color}"><path d="M0 0L${fmt(p[0])} ${fmt(p[1])}"/><path d="M${fmt(p[0]-ux*6-uy*3)} ${fmt(p[1]-uy*6+ux*3)}L${fmt(p[0])} ${fmt(p[1])}L${fmt(p[0]-ux*6+uy*3)} ${fmt(p[1]-uy*6-ux*3)}" fill="none"/>${labels?`<text x="${fmt(p[0]+ux*9)}" y="${fmt(p[1]+uy*9)}" stroke="none" font-family="Arial,sans-serif" font-size="11" text-anchor="middle" dominant-baseline="central">${axis.toUpperCase()}</text>`:''}</g>`;
    }).join('');
    return `<g class="arise-axes-3d" transform="translate(${x} ${y}) scale(${scale})" stroke-width="2.2" stroke-linecap="round" pointer-events="none" aria-hidden="true">${paths}</g>`;
  }
  function gripperSVG({x=0,y=0,orientation=identity(),scale=1,opacity=1,ghost=false}={}){
    const q=normalize(orientation),faces=[];
    function box(cx,cy,cz,w,h,d,color,tilt=0){
      const ct=Math.cos(tilt),st=Math.sin(tilt);
      const verts=[[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]].map(([a,b,c])=>{
        const xx=a*w/2,yy=b*h/2;return rotateVector(q,[cx+ct*xx-st*yy,cy+st*xx+ct*yy,cz+c*d/2]);
      });
      for(const ids of [[0,3,2,1],[4,5,6,7],[0,1,5,4],[3,7,6,2],[0,4,7,3],[1,2,6,5]]){
        const pts=ids.map(i=>verts[i]);
        const u=pts[1].map((v,i)=>v-pts[0][i]),v=pts[2].map((v,i)=>v-pts[0][i]);
        const normal=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
        const shade=.78+.22*Math.abs(dot(normal,[-.3,-.4,.86]))/(Math.hypot(...normal)||1);
        const rgb=color.map(c=>Math.round(c*shade));
        faces.push({z:pts.reduce((s,p)=>s+depth(p),0)/4,svg:`<polygon points="${pts.map(p=>project(p).map(fmt).join(',')).join(' ')}" fill="rgb(${rgb.join(',')})"/>`});
      }
    }
    const body=ghost?[167,173,153]:[105,112,96],metal=[178,184,170],pad=ghost?[172,181,150]:[180,91,69];
    box(0,-94,0,26,13,23,metal);box(0,-69,0,43,43,29,body);box(-5,-71,17,21,25,3,[153,160,144]);
    box(0,-43,0,33,9,21,metal);
    for(const sign of [-1,1]){
      box(sign*23,-29,0,8,34,11,metal,sign*.45);
      box(sign*14,-29,7,5,29,8,[127,137,118],sign*.37);
      box(sign*23,-7,0,12,29,18,pad,sign*-.15);
      box(sign*15,-1,0,5,22,18,[83,69,56]);
      box(sign*17,-44,8,7,7,8,[217,218,203]);
      box(sign*28,-15,8,7,7,8,[217,218,203]);
    }
    faces.sort((a,b)=>a.z-b.z);
    return `<g class="arise-gripper arise-gripper-3d" data-quaternion="${q.map(fmt).join(',')}" transform="translate(${x} ${y}) scale(${scale})" opacity="${opacity}" stroke="#41473c" stroke-width="1.15" stroke-linejoin="round" pointer-events="none" aria-hidden="true">${faces.map(f=>f.svg).join('')}</g>`;
  }
  const api=Object.freeze({identity,normalize,multiply,axisAngle,angleBetween,slerp,rotateVector,project,gripperSVG,axesSVG,axisColors:AXES});
  global.ARISE3D=api;
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(typeof window!=='undefined'?window:globalThis);
