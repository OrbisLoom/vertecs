/** 立体植被原语：Float32只保存原语内坐标，双精度水平原点独立保存。 */
import * as T from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { localPositions } from './local-positions';
type RGB = [number, number, number];
type Origin = { x: number; z: number };
const V = (x=0,y=0,z=0) => new T.Vector3(x,y,z);
const clamp = (x:number) => Math.max(0,Math.min(1,x));
const mul = (c:RGB,k:number):RGB => [c[0]*k,c[1]*k,c[2]*k];
const originOf = (g:T.BufferGeometry):Origin => g.userData.vegOrigin ?? { x:0,z:0 };
/** 在局部旋转/缩放完成后调用；水平位移不写入Float32，Y语义保持原translate。 */
export function translatePlantGeometry(g:T.BufferGeometry,x:number,y:number,z:number) {
    const old=originOf(g);g.translate(0,y,0);g.userData.vegOrigin={x:old.x+x,z:old.z+z};return g;
}
export function tint(g0:T.BufferGeometry,col:(p:T.Vector3,n:T.Vector3)=>RGB) {
    const origin=originOf(g0),g=g0.index?g0.toNonIndexed():g0;
    g.userData.vegOrigin={...origin};g.deleteAttribute('uv');if(!g.attributes.normal)g.computeVertexNormals();
    const n=g.attributes.position.count,C=new Float32Array(n*3),p=V(),nn=V();
    for(let i=0;i<n;i++){p.fromBufferAttribute(g.attributes.position,i);p.x+=origin.x;p.z+=origin.z;nn.fromBufferAttribute(g.attributes.normal,i);const c=col(p,nn);C[i*3]=c[0];C[i*3+1]=c[1];C[i*3+2]=c[2];}
    g.setAttribute('color',new T.BufferAttribute(C,3));return g;
}
export function blob(c:T.Vector3,rx:number,ry:number,rz:number,col:RGB,detail=1,lo=.78,hi=1.1,yaw=0) {
    const g=new T.IcosahedronGeometry(1,detail);g.scale(rx,ry,rz);if(yaw)g.rotateY(yaw);translatePlantGeometry(g,c.x,c.y,c.z);
    return tint(g,p=>mul(col,lo+(hi-lo)*clamp((p.y-c.y+ry)/(2*ry))));
}
export function pad(c:T.Vector3,rx:number,ry:number,rz:number,col:RGB,R:()=>number) {
    const g=new T.IcosahedronGeometry(1,2),p=g.attributes.position,ph=R()*6.283,ph2=R()*6.283;
    for(let i=0;i<p.count;i++){const x=p.getX(i),z=p.getZ(i),a=Math.atan2(z,x),k=1+.13*Math.sin(a*5+ph)+.07*Math.sin(a*9+ph2);p.setXYZ(i,x*k,p.getY(i),z*k);}
    g.scale(rx,ry,rz);translatePlantGeometry(g,c.x,c.y,c.z);
    return tint(g,q=>mul(col,.66+.5*clamp((q.y-c.y+ry)/(2*ry))));
}
export function tube(pts:T.Vector3[],rad:number[],col:(i:number)=>RGB,sides=7) {
    const P:number[]=[],C:number[]=[],I:number[]=[];let u:T.Vector3|null=null;
    for(let i=0;i<pts.length;i++){
        const d=pts[Math.min(i+1,pts.length-1)].clone().sub(pts[Math.max(i-1,0)]).normalize();
        if(!u)u=(Math.abs(d.y)>.95?V(1,0,0):V(0,1,0)).cross(d).normalize();else u=u.clone().addScaledVector(d,-u.dot(d)).normalize();
        const w=d.clone().cross(u),c=col(i);
        for(let j=0;j<sides;j++){const t=j/sides*6.283,p=pts[i].clone().addScaledVector(u,Math.cos(t)*rad[i]).addScaledVector(w,Math.sin(t)*rad[i]);P.push(p.x,p.y,p.z);C.push(...c);if(i<pts.length-1){const k=i*sides+j,k1=i*sides+(j+1)%sides;I.push(k,k1,k+sides,k1,k1+sides,k+sides);}}
    }
    const origin={x:pts[0].x,z:pts[0].z},g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(localPositions(P,3,origin),3));g.setAttribute('color',new T.Float32BufferAttribute(C,3));g.setIndex(I);g.computeVertexNormals();
    const out=g.toNonIndexed();out.userData.vegOrigin=origin;return out;
}
export function rawTris(P:number[],C:number[]) {
    const origin={x:P[0]??0,z:P[2]??0},g=new T.BufferGeometry();g.setAttribute('position',new T.BufferAttribute(localPositions(P,3,origin),3));g.setAttribute('color',new T.Float32BufferAttribute(C,3));g.computeVertexNormals();g.userData.vegOrigin=origin;return g;
}
export class SolidPlantBag {
    g:T.BufferGeometry[]=[];
    readonly origin:Origin;
    constructor(origin:Origin={x:0,z:0}){this.origin={...origin};}
    add(...geometries:T.BufferGeometry[]){this.g.push(...geometries);}
    mesh(name:string,mat:T.Material,noAO=false){
        if(!this.g.length)return null;
        const parts=this.g.map(source=>{const g=new T.BufferGeometry(),origin=originOf(source),p=source.attributes.position,positions=new Float32Array(p.count*3),dx=origin.x-this.origin.x,dz=origin.z-this.origin.z;
            for(let i=0;i<p.count;i++){positions[i*3]=p.getX(i)+dx;positions[i*3+1]=p.getY(i);positions[i*3+2]=p.getZ(i)+dz;}
            for(const key of Object.keys(source.attributes))g.setAttribute(key,source.attributes[key]);g.setAttribute('position',new T.BufferAttribute(positions,3));g.setIndex(source.index);return g;});
        const geo=mergeGeometries(parts);parts.forEach(g=>g.dispose());if(!geo){console.error('[veg2] merge failed: '+name);return null;}
        const m=new T.Mesh(geo,mat);m.position.set(this.origin.x,0,this.origin.z);m.name=name;m.castShadow=true;m.frustumCulled=false;if(noAO)m.userData.noAO=true;return m;
    }
}
